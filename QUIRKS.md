# QUIRKS

Tooling traps in this repo. Read before fighting something; append when something fights you.

- [The rendered page: stylesheets and client-script literals](#the-rendered-page-stylesheets-and-client-script-literals)
- [The DOM stand-in's ceilings, and what needs a real browser](#the-dom-stand-ins-ceilings-and-what-needs-a-real-browser)
- [The check suite's own shapes](#the-check-suites-own-shapes)
- [launchd, TCC and the app bundle](#launchd-tcc-and-the-app-bundle)
- [macOS notifications and sound](#macos-notifications-and-sound)
- [Shell, C and the filesystem](#shell-c-and-the-filesystem)
- [Worktrees, the shared checkout, and two files with the same tail](#worktrees-the-shared-checkout-and-two-files-with-the-same-tail)
- [Vendoring a CJS-shaped npm package under `"type": "module"`](#vendoring-a-cjs-shaped-npm-package-under-type-module)
- [Shapes the page-board stage is pinned to](#shapes-the-page-board-stage-is-pinned-to)
- [First bites](#first-bites)

---

## The rendered page: stylesheets and client-script literals

- [The stylesheet and the markup are checked against each other](#the-stylesheet-and-the-markup-are-checked-against-each-other)
- [No external assets — not even mermaid, now three bare sibling filenames](#no-external-assets-not-even-mermaid-now-three-bare-sibling-filenames)
- [Two stylesheets, one palette](#two-stylesheets-one-palette)
- [A diagram lens holds a clone, and a theme change replaces what it cloned](#a-diagram-lens-holds-a-clone-and-a-theme-change-replaces-what-it-cloned)
- [A CSS *comment* is shipped text, in the stylesheet asset every page links](#a-css-comment-is-shipped-text-in-the-stylesheet-asset-every-page-links)
- [A backtick inside a template-literal payload ends the whole file](#a-backtick-inside-a-template-literal-payload-ends-the-whole-file)
- [Readonly is locked twice — CSS and JS — and reusing chrome inherits both](#readonly-is-locked-twice--css-and-js--and-reusing-chrome-inherits-both)
- [`100vw` is wider than the page whenever the page actually scrolls](#100vw-is-wider-than-the-page-whenever-the-page-actually-scrolls)
- [A percentage padding on a fixed box is of the window, its `inset` of the box](#a-percentage-padding-on-a-fixed-box-is-of-the-window-its-inset-of-the-box)
- [A `:has()` on `body` or `:root` that looks all the way down costs seconds](#a-has-on-body-or-root-that-looks-all-the-way-down-costs-seconds)

### The stylesheet and the markup are checked against each other

`test/check-pure.mjs` ("every class the stylesheet rules on is a class something
actually emits") scans `src/styles.mjs` for every `.class-name` and fails if that
string does not appear in `src/render.mjs`, `src/ui.mjs`, `src/indexpage.mjs` or
`src/markdown.mjs`. So: no speculative CSS. A rule for a class nothing renders is a
test failure, not dead code. Attribute selectors (`[data-status="answered"]`) are
not scanned, which is the escape hatch when a state has no class.

Several rules are asserted by their exact text, not their effect —
`.readonly-banner { display: none;` and `body.readonly .send-bar { display: none; }`.
Keep each of those on one line and keep the wording; reformatting them breaks the
checks.

Asserting a rule by its text is itself a trap: it can match a rule that selects
nothing any browser ever renders (see "Real mermaid node ids are prefixed"). The two
mermaid rules are built from `MERMAID_NODE_SELECTOR` (`src/anchor.mjs`) and checked
by asking whether they would select a REAL node id, not by matching their spelling —
prefer that shape for any new rule whose whole job is to select something.

### No external assets — not even mermaid, now three bare sibling filenames

`renderBoardPage` output must open from Finder with the network off. So: no fetched
fonts, no icon fonts, no CDN CSS. Icons are inline SVG. The one web font, Inter, rides
inside the stylesheet: its Latin woff2 faces (`src/vendor/inter/`, digest-pinned, OFL
licence beside them) are inlined as `data:font/woff2;base64,` URLs, which the pages'
`font-src data:` already admits, so a served page and a saved copy load it from the
stylesheet's own bytes. The rule this used to state, "no web fonts", narrowed to "no
external assets": a face whose `src` points at a host, a path or a sibling file is still
a failure (`test/check-pure.mjs`'s "the stylesheet pulls nothing off the page" row), and
so is a face past 120 KB raw, which every page and saved copy pays. Inter heads the
`body` stack with the system stack after it, so a face that fails to load reads like the
page did before Inter. `document.fonts.check('13px Inter')` answers true when no face
named Inter exists at all, so a check reads the `FontFace` set and measures a text run
instead (`test/browser-check-font.mjs`). Mermaid used to be
the one exception here — imported at runtime from a CDN, degrading to raw source when it
could not be reached — until it was vendored (`src/vendor/mermaid/`, digest-pinned like
every other vendored engine): it is now a THIRD bare sibling asset, loaded and degrading
the same way the other two always have, and no CSP clause names an external host for it
or anything else any more. The one thing carried over unchanged from the CDN days: a
sibling that fails to load (missing, corrupted, a hand-edited archive missing the file)
still degrades to the raw-source fallback rather than a wiped diagram — see src/ui.mjs's
own comment on `looksLikeMermaidEngine` for the shape-checked guard that makes "loaded but
not really the engine" degrade the identical honest way.

This used to read "no external assets, ever", and the page test rejected any `<link
rel=stylesheet>` or `<script src=>` outright. ADR 70 supersedes that: the client script
and the stylesheet are now referenced, not inlined, because 438KB of byte-identical
payload per board was 16MB of an 18MB `pages/`. The rule that replaces it is narrower
and stricter, and `test/check-pure.mjs` now enforces exactly it:

- The reference is a **bare sibling filename** — `href="styles-<hash>.css"`. An absolute
  path, a URL, a protocol-relative `//host/...` and a subdirectory must all still fail.
  That one form is the only one that resolves identically served (`/b/<name>`, the
  daemon's single static route) and opened in Finder (the file next to the page).
- The name is **content-addressed** and the file is **never rewritten or overwritten**,
  so a page keeps loading the exact bytes it was written against forever. A payload
  change mints a new name and leaves the old file alone.
- The script tag is a **deferred classic script**, never `type="module"`: Chrome
  CORS-blocks module scripts over `file:`, so a module reference silently breaks the
  Finder surface. `defer` is what preserves a module tag's execution timing.

Mermaid's own sibling reference reaches a page two ways, neither of them the other two's
always-present static tag (`ui-<hash>.js`/`styles-<hash>.css`). For a BOARD-LEVEL diagram
it is not in the page's markup at all — fetched by a `<script>` element src/ui.mjs's own
client script builds and inserts at runtime, using a bare filename spliced into `ui`'s own
text, so a page with only board-level diagrams never names it. Since ADR 108 a
diagram-bearing html STAGE carries it as a real tag inside its escaped `srcdoc`, prepended
by the renderer, so that page's own bytes DO name it. A board with no diagram anywhere
still names it nowhere. The prune consequence stands either way: a prune
(`sweepUnreferencedAssets`, `src/store.mjs`) has to scan every surviving ASSET's bytes for
a further reference, not just every page's — a board-level-only page never mentions
mermaid, only `ui-<hash>.js`'s bytes do, while the stage case is caught by the page scan
itself (`test/check-prune.mjs` pins both).

The cost, accepted in ADR 70 and widened by mermaid's vendoring: an archive is a file plus
its folder, not one mailable file. `examples/sample-board.html` is committed with its
three siblings for that reason.

### Two stylesheets, one palette

The html-stage iframe is sandboxed and the page's tokens never reach it, so
`stageAgentScript` (`src/render.mjs`) hand-maintains its own copies: the hover
outline as a literal hex, and `.cb-anchor-sent` (`cursor: not-allowed`) as the same
class name kept in step by convention and nothing else.

The hex tracks `--accent`'s **light** value in both themes, because the requirement
is not "matches the token" but "has contrast on the surface it renders on": a
per-palette neutral artboard (`--stage-bg`: `#c3c6cd` dark, `#e6e8ee` light), which
must stay light in both. The stage frame (`.html-stage`)
declares `color-scheme: light`, so a srcdoc painting no background renders the UA's
light-scheme ink on it whatever the board's theme: black text and the `#0000ee` link
blue. `test/check-pure.mjs` asserts each part separately (the two `--stage-bg` values
differ; outline >= 3:1 against **each** surface; black text and the link blue >= 4.5:1
on each; equality with the light accent), so a palette change fails on the part it
broke.

**The frame's scheme and its document's have to agree, or the artboard is gone.** A
frame whose used `color-scheme` differs from its document's is painted an opaque canvas
of the document's scheme, never a transparent one, and no computed style reports it:
only pixels do (`test/browser-check-stage-fold.mjs`'s default-ink rows read a
screenshot). Measured in Chrome on a dark board, artboard `#c3c6cd`:

| frame element | stage document | empty area | default text | unstyled link |
| --- | --- | --- | --- | --- |
| inherits dark | stamped dark | artboard | `#ffffff`, 1.71:1 | `#9e9eff`, 1.40:1 |
| inherits dark | unset or stamped light | opaque `#ffffff` | `#000000`, 21:1 | `#0000ee`, 9.40:1 |
| inherits dark | stamped dark, `html{color:#000}` | artboard | `#000000`, 12.28:1 | `#9e9eff`, 1.40:1 |
| `light` | unset or stamped light (what ships) | artboard | `#000000`, 12.28:1 | `#0000ee`, 5.50:1 |
| `light` | the mock's own `color-scheme: dark` | opaque `#121212` | `#ffffff`, 18.73:1 | `#9e9eff`, 7.84:1 |

So `applyTheme` sets `data-theme` and never `color-scheme`, and the frame's rule
carries the declaration: take either half away and a row above is what a dark board
shows. `prefers-color-scheme` inside the frame follows the frame element's scheme, so
it reads light in every stage.

The stage is the only thing that has ever needed this. The self-contained 401
refusal page is a separate case — "cannot link the stylesheet" is not "cannot read
the palette" — and emits both token blocks from `palettes` at render time, painting
through `var()` instead.

### A diagram lens holds a clone, and a theme change replaces what it cloned

`mermaidThemeVariables()` (`src/ui.mjs`) reads live computed style through
`MERMAID_TOKEN_MAP`, so nothing about mermaid's colours is hand-maintained — but
"downstream of the tokens" only holds at the moment a clone is taken. A theme change
runs `runMermaidRedrawPass`, which REPLACES each inline `<svg>`, and an already-open
lens goes on holding a clone of the replaced one (measured: dark diagram inside light
chrome). Only reachable through `src/theme.mjs`'s `matchMedia` listener, since the theme
control is off the screen at full size — i.e. the reader who leaves a diagram
open while macOS switches at sunset. `lensRetheme` re-clones from the fresh svg and
`test/check-mermaid-theme.mjs` fails when the call is removed.

### A CSS *comment* is shipped text, in the stylesheet asset every page links

`src/styles.mjs` is one stylesheet, served whole as the content-addressed `styles-<hash>.css`
that a board page links as a sibling and the home page links at `/b/` (ADR 70, 139). Its
comments ride in those bytes to every reader, so prose in it is shipped text, not a private
note. The home page used to inline it, and then `test/check-pure.mjs`'s index-row check
(`assert.doesNotMatch(html, /\bround \d/i)`, over the whole page) failed on a CSS comment
reading "a control that vanishes at round 1", naming the index row, not the stylesheet. A
check that greps the asset's bytes, or a page that inlines the stylesheet again, reads your
comments the same way.

### A backtick inside a template-literal payload ends the whole file

`src/ui.mjs`'s `ui`, `src/styles.mjs`'s `styles`, `src/render.mjs`'s `stageAgentScript()`
and `src/theme.mjs`'s `themeBootScript` each carry their entire payload as one template
literal, so `render.mjs` can inline it verbatim. A markdown-style code span in a comment
*inside* that literal is a real backtick to the parser: it closes the literal early and
reopens at the next one, leaving whatever sat between them as invalid top-level JS.

Two more literals have the same trap without carrying a client script:
`src/indexpage.mjs`'s `indexScript` (its own header comment states the ban) and
`src/pomodoro-widget.mjs`'s `pomodoroWidget()` return, which is HTML — so the comments
that break it are `<!-- ... -->` ones, where a backticked identifier reads as perfectly
ordinary prose. That one surfaces like `styles` does: the outer module fails to parse and
`node --check src/pomodoro-widget.mjs` names the line (reproduced, 2026-08-10). Write the
identifier bare, or in single quotes.

How the break surfaces splits the four literals in two, and the difference is worth
knowing before you go looking. `src/styles.mjs` is mostly CSS, so a stray backtick in a
CSS comment usually leaves the *outer file* invalid too: `node --check src/styles.mjs`
fails and names the stray backtick's own line (reproduced). The other three —
`src/ui.mjs`'s `ui`, `src/render.mjs`'s `stageAgentScript()`, `src/theme.mjs`'s
`themeBootScript` — carry JS that stays plausible top-level JS after the literal closes
early, so the outer file still parses cleanly and `node --check` reports nothing. There
the break surfaces nowhere near the typo: `npm run check` fails a pile of unrelated checks
with `SyntaxError: Unexpected identifier` at whatever module imported the broken file
first, and only running the extracted string through
`new Function('document','window','location', ui)` (as every check in `test/` does) proves
the *client script itself* still parses. So: `node --check <file>` is the cheapest probe
and worth running first, but a clean result rules the typo out only for `styles`; edits
that passed it and failed the `new Function` round have happened repeatedly.

Quote identifiers with single quotes in comments inside these literals — the existing
convention in all four (`src/ui.mjs`'s own "'## Send btn' is exactly as mintable as
'## Board data'"). Backticks are fine outside the literal and inside real `${...}`.

### Readonly is locked twice — CSS and JS — and reusing chrome inherits both

`.mode-toggle` (`src/styles.mjs`/`src/ui.mjs`) is hidden in a read-only archive by
TWO independent mechanisms: `body.readonly .mode-toggle { display: none; }` in the
stylesheet, AND `src/ui.mjs`'s blanket `qsa('textarea, input, button').forEach(el =>
el.disabled = true)` readonly loop. The theme control reuses `.mode-toggle`'s chrome
by design but has to stay live in readonly, and carving it out of only one mechanism
produces a control that LOOKS fixed and isn't: out of the CSS alone leaves it visible
but `disabled` (and the stand-in's `dispatchEvent` does not model a browser's native
click-suppression on a disabled element, so a check that dispatches a click and reads
the result passes against a genuinely dead button); out of the JS loop alone leaves it
`display: none`.

Neither existing rule was edited to add the exception: the fix in both places is an
ADDITIONAL rule stated as an override, so each reads as the carve-out it is. Before reusing a control's class for one with different readonly semantics,
grep every place that class is gated on `body.readonly`: CSS and JS are not the same
gate.

### `100vw` is wider than the page whenever the page actually scrolls

The classic full-bleed-inside-a-centred-column trick (`left: 50%; transform:
translateX(-50%); width: 100vw`) breaks the instant the page it's on has a real
vertical scrollbar: `vw` units are defined against the viewport's full width,
scrollbar included, while the space a scrollbar-bearing page actually has to paint
into is narrower by however wide that scrollbar is. A box sized in `vw` therefore
overflows the true content width by the scrollbar's own width — on a page that had
no horizontal scrollbar before, this trick is what gives it one.

It presented extending `body.page-board`'s full-bleed header wash (`src/styles.mjs`,
`body.page-board .board-head::after`, `inset: 0`) to an ORDINARY board's sticky
header, which sits inside a centred 1120px column rather than covering the whole
viewport — a live bug there, since it is the document itself that scrolls.
`test/dom-stand-in.mjs` cannot catch it at all: it has no layout, so no scrollbar,
so no width to overflow, which is why the whole suite stayed green while a real
Chrome, scrolled far enough for a real scrollbar to appear, showed the seam.

Use `document.documentElement.clientWidth` instead, which excludes the scrollbar by
definition: write it to a custom property (`--doc-w`, `measureDocWidth`,
`src/ui.mjs`) and use THAT in place of `100vw` (the re-measure trigger and its
cosmetic-gap tradeoff are commented at the call site). Verify anything using this
trick in a real browser, on a page long enough to actually need a scrollbar — the
one case that matters is also the one no automated check here can produce.

---

### A percentage padding on a fixed box is of the window, its `inset` of the box

`body.page-board .board-head` is `position: fixed` from `left: var(--outline-w)`, so its
`padding-inline: 50%` is half the window while its `::before`'s `inset-inline: 50%` is half the
header. With no outline beside it the two agree; with one, the condensed controls stood half the
outline's width to the right of the pill drawn for them. A percentage padding there takes
`- var(--outline-w) / 2`. `test/browser-check-outline.mjs` measures the controls inside the pill.

### A `:has()` on `body` or `:root` that looks all the way down costs seconds

`body:has(.round-current[data-page="go"])::before { ... }` paints a page's light, and any
element added anywhere under `<body>` may now match it, so each insertion has the browser
style the page again. Mermaid adds a label, measures it and adds the next, hundreds of
times a diagram: with three such rules each measure took 13 ms on a board of 14,000
elements against 0.02 ms without, and going to a round of diagrams took 11 s against 0.5 s
(2026-12-22, headless). `:root:has(body.asks-page)` does it too, at 0.3 ms a
rule: it looks for a `body` at any depth. So the page says what it is on `<body>` (a class,
`data-round-page`), or the rule asks its children alone, `:root:has(> body.asks-page)`.
`test/check-pure.mjs` refuses the rest; `test/browser-check-speed.mjs` measures it.

### A scroll timeline on a box of the board's own page hangs it

`animation-timeline: scroll(self inline)` on `.front-graph`, to fade the edge more lies beyond,
left the front page never answering again: every `Runtime.evaluate` timed out, at 390, 820 and
1288px, whether the graph scrolled or not and with `mask-size` and `mask-position` out of the
keyframes too (Chrome 155 headless, 2026-12-22). The same rules in a kit stage's frame ran fine.
The cause was not found. `src/fading-edges.mjs` reads the scroll by script instead.

It first looked harmless: this Mac asks for less motion, headless Chrome takes that over, and the
page's own `* { animation: none !important }` had switched the fade off unseen.

### `reading-flow` on a grid of controls can lose the Tab key

`reading-flow: grid-columns` on the question page's grid, to have the Tab key go down the left
column before the pictures, made Tab from the top of the page skip every control of the question,
open or sent, at 1288 and 1600px (Chrome 155 headless, 2026-12-22). A walk that began with the
focus already inside the question went through all of them, so a check that starts there stays
green. The keyboard follows the markup instead, and a Tab row starts at the page's top.

## The DOM stand-in's ceilings, and what needs a real browser

- [`ResizeObserver` does not necessarily deliver an initial observation](#resizeobserver-does-not-necessarily-deliver-an-initial-observation)
- [Real mermaid node ids are prefixed, and `^=` will not see them](#real-mermaid-node-ids-are-prefixed-and--will-not-see-them)
- [`setPointerCapture` on pointerdown steals the click from what you clicked](#setpointercapture-on-pointerdown-steals-the-click-from-what-you-clicked)
- [The stand-in has no layout: no `IntersectionObserver`](#the-stand-in-has-no-layout-no-intersectionobserver)
- [The stand-in's `appendChild` copies a node it should move](#the-stand-ins-appendchild-copies-a-node-it-should-move)
- [The stand-in's `querySelector` refuses the `>` child combinator](#the-stand-ins-queryselector-refuses-the--child-combinator)
- [`.code-row` is an inline box, and `display: block` double-spaces the copy](#code-row-is-an-inline-box-and-display-block-double-spaces-the-copy)
- [CSS `anchor()` needs its anchor earlier in the DOM, and failure computes `bottom: auto`](#css-anchor-needs-its-anchor-earlier-in-the-dom-and-failure-computes-bottom-auto)
- [The cascade resolver cannot see an interaction pseudo-class](#the-cascade-resolver-cannot-see-an-interaction-pseudo-class)
- [`scrollHeight` and `clientHeight` model exactly one fact](#scrollheight-and-clientheight-model-exactly-one-fact)
- [Nothing scrolls, but a `scroll` listener can still be driven](#nothing-scrolls-but-a-scroll-listener-can-still-be-driven)
- [A sandboxed `srcdoc` frame's own script runs before its first layout — `load` does not help](#a-sandboxed-srcdoc-frames-own-script-runs-before-its-first-layout--load-does-not-help)
- [A `display:none` iframe keeps its inner scroll offset and fires no event on the way back](#a-displaynone-iframe-keeps-its-inner-scroll-offset-and-fires-no-event-on-the-way-back)
- [`cloneNode` in the stand-in never hands back an `IframeElement`](#clonenode-in-the-stand-in-never-hands-back-an-iframeelement)
- [`readyState`'s default is not one fact, it's three, and only one of them should change](#readystates-default-is-not-one-fact-its-three-and-only-one-of-them-should-change)
- [The thing that scrolls a rendered artifact is often not its document](#the-thing-that-scrolls-a-rendered-artifact-is-often-not-its-document)
- [Driving the real page in real Chrome](#driving-the-real-page-in-real-chrome)
- [The `claude-in-chrome` extension's own coordinate system, and its window resize](#the-claude-in-chrome-extensions-own-coordinate-system-and-its-window-resize)
- [A harness that imports `src/` serves the code as it was at startup](#a-harness-that-imports-src-serves-the-code-as-it-was-at-startup)
- [Growing the viewport after load mis-positions anchor pins](#growing-the-viewport-after-load-mis-positions-anchor-pins)
- [A pin over an html stage arrives after the round flip, not with it](#a-pin-over-an-html-stage-arrives-after-the-round-flip-not-with-it)
- [Preview harness](#preview-harness)
- [A driven tab does not paint, and half the stage channel needs a paint](#a-driven-tab-does-not-paint-and-half-the-stage-channel-needs-a-paint)
- [Headless Chrome's scrollbars follow the Mac's Show scroll bars setting](#headless-chromes-scrollbars-follow-the-macs-show-scroll-bars-setting)
- [A sandboxed frame below the first screen paints blank in a screenshot](#a-sandboxed-frame-below-the-first-screen-paints-blank-in-a-screenshot)
- [A stage below the fold reports no height in headless Chrome until it is scrolled to](#a-stage-below-the-fold-reports-no-height-in-headless-chrome-until-it-is-scrolled-to)
- [A press just after a scroll goes to what stood there before](#a-press-just-after-a-scroll-goes-to-what-stood-there-before)
- [The stand-in has no `contains()`](#the-stand-in-has-no-contains)
- [The pomodoro master switch navigates the tab](#the-pomodoro-master-switch-navigates-the-tab)

### `ResizeObserver` does not necessarily deliver an initial observation

The spec has `observe()` queue a first record, and nearly every write-up says so, so
"observe it and let the first delivery be the initial measurement" reads like the tidy
version. Measured in Chrome 152 against `.board-head-actions`, an element already laid
out at page load and never resized again: the callback fired **zero** times. The pill's
`--pill-half` (ADR entry 40's amended condense) was therefore never written for the
whole session, and the header sat at the stylesheet's rough default with nothing on the
console to say why.

Call the measurement yourself, then observe for later changes. The explicit call costs
one line; relying on the initial delivery costs a silent wrong value on first paint,
which is exactly the state a reader spends most of their time in.

The stand-in cannot catch this class at all: it has no box model and no
`getComputedStyle`, so any layout measurement is browser-only by construction. Anything
in `src/ui.mjs` that measures is written to feature-detect and return early, which is
what keeps the checks green while leaving the real answer to a real browser.

### Real mermaid node ids are prefixed, and `^=` will not see them

Mermaid 11 (the version vendored, `src/vendor/mermaid/`) namespaces every flowchart node id with
the diagram's own generated svg id:

    mermaid-1785397890978-flowchart-shim-0     <- real
    flowchart-shim-0                           <- what the checks used to assume

Anything matching `^flowchart-` therefore matches **nothing** in a real browser. That
one assumption killed the entire diagram gesture — click walk-up, hover affordance,
pointer cursor and pin rendering all keyed off it — while a 380-line dedicated check
stayed green, because the check hand-wrote the unprefixed shape into its `window.mermaid`
mock. Use `MERMAID_NODE_SELECTOR` / `parseMermaidDomId` from `src/anchor.mjs`; both
accept the prefixed and bare forms. The real ids are recorded in
`test/fixtures/mermaid-real-ids.json`, copied out of a browser — if you need to change
what shape the checks assume, change that file, and re-record it from a browser rather
than reasoning about it.

### `setPointerCapture` on pointerdown steals the click from what you clicked

Any drag-to-pan surface will reach for `element.setPointerCapture(ev.pointerId)` in
its `pointerdown` handler, and this repo's diagram lens copied that shape. While a
capture is active Chrome retargets **everything that follows** at the capture element:
`pointerup`, `mouseup` and, crucially, the `click` the pair produces. So a click
handler on that same surface sees `ev.target === theSurface`, not the thing under the
pointer, and any `ev.target.closest(...)` walk-up finds nothing. Measured in Chrome
150: the lens's own comment gesture was dead for exactly this reason, while every check
in `test/check-mermaid-anchor.mjs` — which drives the whole gesture end to end through
the DOM stand-in — stayed green, because there is no such thing as pointer capture in
the stand-in.

The fix is to take the capture **only once the press has actually become a drag**
(past a few pixels of movement), never on the press itself: a plain click then never
has capture active and targets normally, and a genuine pan is captured before it can
leave the element. `test/check-pure.mjs` pins the shape of that, which is as far as a
check without a browser can go.

### The stand-in has no layout: no `IntersectionObserver`

`test/dom-stand-in.mjs` never defines `IntersectionObserver` at all, so any code built
on one runs under no check unless a check drives it by hand.

It presents as silence, not failure: every construction site (`setupSendBarDock`,
`src/ui.mjs`) guards on `typeof IntersectionObserver !== 'function'` and returns
immediately when it's missing — which keeps the stand-in from throwing, but also means
anything decided *inside* the callback is untested by default.

Prefer explicit state over measured position for anything that has to be checkable
here — rounds are pages now (ADR 42), decided by one class and one variable rather
than an observed scroll position, which is what lets `test/check-round-pages.mjs`
assert directly. When an observer is unavoidable, install `StandInIntersectionObserver`
and fire its callback yourself, in both directions.

### The stand-in's `appendChild` copies a node it should move

A browser's `appendChild` takes a node out of the place it had. `test/dom-stand-in.mjs`'s pushes it
and leaves the old place holding it too, so reordering a list's own rows with it lists some twice in
a check and draws right in Chrome. `insertBefore(node, null)` moves in both.

### The stand-in's `querySelector` refuses the `>` child combinator

Its selector engine implements only the subset `src/ui.mjs` actually uses, and the
child combinator is outside it: `querySelector('.parent > .child')` throws rather than
silently matching nothing. The message names the ceiling, so the cost is one confused
minute, not a wrong green — but a check that wants a direct-child relation should
select the descendant and assert `.parentElement` (the existing checks' idiom), or
extend the stand-in deliberately rather than working around it with a looser selector
that would keep matching after a DOM restructure.

### `.code-row` is an inline box, and `display: block` double-spaces the copy

A gutter-numbered code block joins its rows on the newline bytes already in the
text, under `white-space: pre` -- each of those newlines is a real line break in
its own right. Make the row `display: block` as well (the road taken by an
absolutely positioned gutter, which needs the row as its containing block) and
every line breaks twice: the row's own block break, plus the newline between two
rows forming an anonymous block. Measured in Chrome against
`examples/sample-board.html`: a 19.38px row box on a 41.77px row-to-row delta,
and a selection read back over a five-line block returning 8 newlines for the 4
in its text. Every gutter-numbered block rendered and copied double-spaced alike.

The suite cannot see it: the copy promise is about what the browser's selection
yields, and the checks assert `textContent` -- a different string, correct
throughout. Keep the row inline, keep exactly one line-break mechanism, and
reserve the gutter with an in-flow `inline-block` `::before`; the full trade-off
is written above the `.code-row` rules in `src/styles.mjs`.

### CSS `anchor()` needs its anchor earlier in the DOM, and failure computes `bottom: auto`

`anchor()` positioning requires the anchor to precede the positioned element in
DOM order. The round pager's dock, since deleted, rendered after `.blocks`, and the
floating comment panel is nested inside a block within `.blocks`, so the panel could
never anchor to the dock -- and with that worked around it still failed on a separate
containing-block requirement, the computed value quietly falling back to
`bottom: auto`. Confirmed in a real browser; the stand-in has no layout, so
every check stays green while the panel sits in the wrong place.

The shape that survives is the `ResizeObserver` entry above, applied: measure
the anchor's real box yourself, write it to a custom property, and let the live
property recompute `bottom` (`--doc-w`, `measureDocWidth`, `src/ui.mjs`).

### The cascade resolver cannot see an interaction pseudo-class

`resolveComputedProperty` (the stand-in's `getComputedStyle` substitute) deliberately
makes any compound it can't evaluate — `:hover`, `:disabled`, `:focus`,
`::-webkit-scrollbar` — never match, so a rule gated on one of those is invisible to
every check that reads a computed value.

It presented as a chevron that stayed on the page: adding
`.round-flip:disabled { display: none }` hid it on every single-round board and at
both ends of every other one, and left the whole suite green (verified) — nothing
computes a different value, because the rule never applies in the stand-in.

Assert the invariant structurally instead of by computed value: parse every rule
whose selector mentions the control at all, whatever state it's gated on, and assert
none sets `display: none` / `visibility: hidden` / `opacity: 0` — the inverse of asserting a
rule exists by its spelling, which can match a rule that selects nothing (see the
mermaid-selector entry above): asserting a class of rule does NOT exist can't be
fooled the same way. Keep computing the property too for states that DO have a class
(`body.readonly`, `body.page-board`, `body.sent-page`), which the resolver evaluates
correctly and a structural scan keyed on the control's class would miss.

### `scrollHeight` and `clientHeight` model exactly one fact

The stand-in reads `0` for any node not in a document, and otherwise whatever a
fixture declared via `data-standin-client-height` / `data-standin-scroll-height`.
Nothing is computed — an undeclared connected element reading `0` means "this stand-in
knows no box for this node", never "this node is 0px tall".

It presents as a value that is silently right most of the time: `wireRoot` runs
against a detached subtree on every push path, and a real browser also reports 0/0
there — so anything that measures at wire time measures zero, matching the stand-in
by coincidence. `unlockCodeCapForDrag` (`src/ui.mjs`) once claimed its one-shot unlock
marker *before* the comparison it guards, so the marker burned with the unlock never
having run: every code block arriving over SSE was permanently undraggable, and the
match against real Chrome's own 0/0 detached reading meant nothing here caught it.

Don't grow this into a layout model — anything whose answer depends on real layout
still belongs in a real browser. Pin the fact you found by hand with a check that
declares both a detached and an attached height, the way
`test/check-anchor-push.mjs` does (0/0 detached, 480/4478 attached), so a short block
left alone is what stops a version that "fixes" this by unlocking everything.

### Nothing scrolls, but a `scroll` listener can still be driven

There's no `scrollY`, no `scrollTop` that moves, and no gesture in the stand-in, so
anything gated on the artifact being scrolled inside its frame — the page board's
condensing header (ADR 40) — looks untestable.

It is not: a check can set `frame.contentWindow.pageYOffset` (or an element's
`scrollTop`) by hand and dispatch `{ type: 'scroll', target }` on the frame's
DOCUMENT, which runs `stageAgentScript`'s own listener for real and produces the real
message (`test/check-page-board.mjs`). Dispatching on the window instead does
nothing: the stand-in's `dispatchEvent` hands an event to the window's capture
listeners and then walks `parentElement` only, so there is no other capture path and
no document in the ancestor chain to reach a document listener.

Dispatch on the document with an explicit `target`, matching the real listener's own
registration (a capture-phase one on `document`) — driving the listener at its
registration point is the honest substitute; that a capture listener genuinely sees
an inner element's scroll is a browser fact, measured separately.

### A sandboxed `srcdoc` frame's own script runs before its first layout — `load` does not help

A variant option's stage self-reports its content height, since the parent cannot reach
`contentDocument` at all to measure it. Reading `document.body.scrollHeight` from
**inside** that frame's own script gives `0` — not only synchronously, but at
`DOMContentLoaded`, at `load`, and inside a zero-delay `setTimeout`. `load` firing early
is the sharpest part: a `srcdoc` document with no external subresource has nothing to
wait for, so `load` measurably fires before the frame has been given a rendering
opportunity at all. Reading the identical property from outside the frame (an
`allow-same-origin` variant, for diagnosis only) reads correctly, so the content does
lay out; the defect is entirely about *when* the frame's own script can observe it.
`reportHeightAfterLayout` (`src/render.mjs`) waits for two nested `requestAnimationFrame`
calls, since an rAF callback runs as part of the same per-frame step that performs
layout, unlike `load`.

The stand-in defines neither `requestAnimationFrame` nor `ResizeObserver`, so a check
driving `reportHeight()` directly against a fixture-declared box stays green whether or
not the deferral exists. The check that pins the fix stubs `requestAnimationFrame`
itself (`withCapturedRAF`, `test/check-pure.mjs`) to CAPTURE callbacks, asserts the
report is not yet applied after `loadSrcdoc()`, then drains the queue and asserts it is —
proving the deferral exists structurally, not that a browser's timing is what the fix
assumes.

Second measurement, worth carrying separately: in an automation-driven tab
`document.visibilityState` is stuck at `'hidden'` (`document.hasFocus()` can be forced
true with a synthetic click; visibility cannot), and in that state neither a bare
`requestAnimationFrame` nor a `ResizeObserver` callback fires at all — not merely late,
even 4s after a forced resize. That matches Chrome's documented background-tab
throttling: a board opened into a background tab will not get an accurate stage height
until the reviewer looks at the tab, and `src/styles.mjs`'s `.choice-variant .html-stage`
starting height (320px, deliberately equal to the fixed floor it replaces) is what they
see until then.

### A `display:none` iframe keeps its inner scroll offset and fires no event on the way back

Rounds are the board's pages and a page that is not current is `display:none`, not
removed — so every round's iframe stays mounted and running the whole time. What
that does to the frame's own scroll position is not guessable from spec reading; it
needs a real-browser probe. Measured in Chrome 152 (Blink), against a probe
mirroring `.round` / `.round-current` exactly:

    1 after scrollTo(800), visible: pageYOffset=800  innerH=657 contentH=4000 events=[]
    2 while display:none:           pageYOffset=0    innerH=657 contentH=657  events=[]
    3 after re-show (sync):         pageYOffset=800  innerH=657 contentH=4000 events=[]

Two facts, and the second is the one that bites. The offset is **restored** on
re-show, so the reader comes back exactly where they left the artifact. And **no
`scroll` event fires** anywhere across the whole hide/show cycle, so nothing
re-reports it — and `reportScroll` (`src/render.mjs`) would early-return on an
unchanged `top` even if one did. So anything the parent derived from a scroll report
(`src/ui.mjs`'s `stage-scrolled`, the back-to-top control) has to be **derived from a
remembered value on the way back in**, never cleared on the way out and waited on:
the stage will not speak again. `refreshStageChrome` is that derivation, and
`test/check-round-pages.mjs` drives a flip away and back to pin it.

Gecko/WebKit untested, though Gecko has explicit scroll save/restore across frame
reconstruction. A `visibility`-based hide would not have the problem at all; the code
uses `display`, because the page must not reserve the hidden round's box.

### `cloneNode` in the stand-in never hands back an `IframeElement`

`test/dom-stand-in.mjs`'s `Element.cloneNode` builds `new Element(this.tag)` — attributes
and children are copied faithfully, the CLASS is not. So a clone of an `<iframe>` is a
plain `Element`: no `contentDocument`, no `contentWindow`, no `loadSrcdoc()`, and
therefore nothing a check can run the stage-side agent script inside or forge a message
from. `document.createElement('iframe')` does give you a real `IframeElement`
(`StandInDocument.createElement` special-cases the tag), so page code that mints a frame
at runtime should build it with `createElement` plus explicit `setAttribute` rather than
`cloneNode(false)`. Not a correctness difference in a browser — but it decides whether
the result is testable here.

### `readyState`'s default is not one fact, it's three, and only one of them should change

`test/dom-stand-in.mjs`'s `StandInDocument` backs THREE different documents, and only
one of them should default `readyState` to `'loading'` rather than `'complete'`:

- The outer page (`parseHTML`) needs to start `'loading'`: a real page (where this
  script runs inline in `<head>`, before `<body>` exists) never takes the
  `else { wire(); }` branch `src/theme.mjs`'s `themeBootScript` falls into when
  `readyState` reads `'complete'` too early. A caller calls `document.finishParsing()`
  (flips `readyState` to `'complete'`, dispatches a real `DOMContentLoaded`) at the
  point it wants to simulate the parser reaching the end of the document.
- The `about:blank` placeholder every `<iframe>` gets the instant it is parsed
  (`aboutBlankDocument`) — genuinely `'complete'` immediately in a real browser, and
  `test/check-click.mjs` already asserts this. Set it explicitly to `'complete'`
  after construction; the class default (`'loading'`) is wrong for this one.
- An html-stage's real `srcdoc` content once `loadSrcdoc()` "loads" it — nothing reads
  this one's `readyState`, but leaving it `'loading'` forever would be a lie the next
  reader inherits.

Get the split wrong and `test/check-click.mjs`'s about:blank assertion breaks for a
reason unrelated to the fix.

Separately, the real ordering is easy to get backwards: a `<script type="module">`
(`ui`, no `async`) is a DEFERRED script by spec, which runs AFTER parsing finishes but
BEFORE `DOMContentLoaded` fires — so a loader that wants both real scripts to have run
must call `themeBootScript`, then `ui`, then `finishParsing()`, in that order.

### The thing that scrolls a rendered artifact is often not its document

An html stage's own document is frequently *not* what scrolls. A page designed as a
page routinely ships an app-shell layout — a fixed sidebar beside a
`height: 100vh; overflow-y: auto` main pane — and in that shape, measured in Chrome
151:

    window.scrollY          0        <- while the frame visibly shows section three
    #main.scrollTop         700
    scroll events on window 0

So anything that reads the viewport reports `0` forever, anything that writes
`window.scrollTo` is a silent no-op, and a plain `window.addEventListener('scroll')`
never fires at all — an element's scroll event does **not** bubble. All three failed
together in `stageAgentScript`, which is how the page board's header stopped
condensing and its back-to-top control became a button that did nothing.

The fix generalises: let the element identify **itself**. A capture-phase listener
(`document.addEventListener('scroll', fn, true)`) sees both the viewport's own scroll
and any element's, and `ev.target` is the thing that moved; remember it, then read
and write *that*. Correct by construction rather than by scanning for scrollable
boxes, and the ordering is airtight — a control that only appears after a report
cannot be clicked before the target is known.

Two traps inside the fix. `try { el.scrollTo({...}) } catch` is **not** a guard
against this class of bug: a `scrollTo` that silently does nothing never throws, so
the catch never runs — feature-detect, and keep `scrollTop = n` as the floor.
And quirks mode is a red herring here: a srcdoc fragment with no doctype is
`CSS1Compat` anyway (the parser's synthetic wrapper carries one), `scrollingElement`
is `HTML`, and read and write agree fine — the problem was never the mode.

### Driving the real page in real Chrome

**A page expression is a template literal, so its regex escapes need doubling.** `/\s+/` written
inside a browser check's `` `...` `` expression reaches the page as `/s+/` and splits on the letter
s, with no error (2026-12-03, `browser-check-strip.mjs`'s MEASURE). Write `\\s`, or compare
strings.

**Not every "real browser" is rendering.** A tab driven through the `claude-in-chrome`
extension reports `document.visibilityState === 'hidden'` and `hasFocus() === false`
permanently, even after a screenshot. Chrome then runs no rendering updates, so
`requestAnimationFrame` and `scroll` events never fire and `setInterval` is clamped to
~1s — a perfectly working page-board scroll then looks like a total failure. **Check
`visibilityState` and whether a bare `requestAnimationFrame` fires before believing any
measurement about scrolling, animation or timing.** `--headless=new` over CDP reports
`visible` and fires both.

Chrome is scriptable over the DevTools protocol with no dependencies — Node 24's native
`WebSocket` plus `chrome --headless=new --remote-debugging-port=N`,
`Target.attachToTarget` and `Input.dispatchMouseEvent` is enough to hover, click and
read the DOM.

Once driving it, each of these silently produces a wrong measurement rather than an error:

- **The page board's condense needs a real wheel event over the stage**, not
  `window.scrollTo` on the parent (which moves nothing) — the stage is a sandboxed
  opaque origin, so `frame.contentWindow` throws. `Input.dispatchMouseEvent { type:
  'mouseWheel' }` at the frame's centre is what scrolls it.
- **`<html>` carries `scroll-behavior: smooth`.** Set
  `documentElement.style.scrollBehavior = 'auto'` before measuring, assert you're
  actually at the bottom (`scrollHeight - scrollY - innerHeight < 2`), and re-measure
  coordinates in a separate eval after any `scrollIntoView` settles — a mid-scroll
  read is stale and the click lands unrelated.
- An iframe stage's mock content usually fills only a slice of the frame; clicking the
  empty area anchors nothing and reads like a dead gesture. Probe several points.
- A pointer capture taken between a dispatched `mousePressed`/`mouseReleased` pair
  retargets the resulting `click` — see `setPointerCapture` above.
- **`Input.dispatchTouchEvent` lifts one finger by `touchEnd` naming that finger**, not
  by a `touchMove` that leaves it out: the omitted finger stays down and the next move
  pinches again. `touchEnd` with an empty list lifts every finger.
- **An inline `style.transform` reads back rounded to six significant digits**, so a
  view parsed from it matches the page's own numbers only to that precision
  (`test/browser-check-mermaid-stage.mjs`'s touch rows compare within it).
- `/json/new` rejects a plain `GET` with a 200 response carrying an error STRING, so
  `resp.json()` fails pointing nowhere near the cause. Use `{ method: 'PUT' }`.
- A race that only exists "while the render is in flight" needs the render to take
  measurable time, or the probe lands after the page has settled and reads as a pass.
  Sample the DOM every few ms after navigation to confirm the window is wide enough first.

### The `claude-in-chrome` extension's own coordinate system, and its window resize

Driving a page through the `claude-in-chrome` MCP tools (`computer`/`find`/
`javascript_tool`) rather than a raw CDP driver has two traps of its own.

`resize_window` called on an already-navigated tab changes `outerWidth`/
`outerHeight` but leaves `window.innerWidth`/`innerHeight` (the CSS viewport
the page's own layout uses) untouched — resize BEFORE navigating instead, on
a freshly created tab; `innerWidth`/`innerHeight` then do reflect the request
(not always exactly — treat the resulting size as approximate, read it back
with `javascript_tool` rather than trusting the requested numbers).

`computer`'s `left_click` with a `coordinate: [x, y]` does not reliably land on
the intended element, in either the raw CSS-pixel coordinate space or the
screenshot's own (larger, DPR-scaled) pixel space — a click that should have
hit a specific button can produce no DOM effect and no network request at
all, silently, with nothing to say the click missed. `find` (which returns a
`ref_N` against the real accessibility tree) plus `computer`'s own `ref`
parameter lands correctly instead, confirmed by a genuine resulting `fetch`
showing up in `read_network_requests` — prefer `find` + `ref` over raw
coordinates for anything where "the click either did something or didn't"
matters, and treat a coordinate click that doesn't error but also doesn't
change anything as a probe that missed, not as proof of a dead control.
`find` does not reach inside a cross-origin sandboxed `srcdoc` iframe (an
html stage's own content, `allow-scripts` only) — nothing in that
accessibility tree is reachable, by the same isolation
`test/check-stage-isolation.mjs` exists to prove.

### A harness that imports `src/` serves the code as it was at startup

The throwaway preview server imports `renderBoardPage` once, so `src/ui.mjs`'s
client-script template literal is captured at boot. Editing `src/` and re-running the CDP
driver silently re-tests the OLD page, with nothing on screen to say so. Restart the
server after every `src/` edit.

Related: in headless Chrome a `fetch` from a tab that is not the focused one can stay
pending indefinitely. A driver that opens and closes several tabs should run any
fetch-dependent assertion first, or give it its own browser.

### Growing the viewport after load mis-positions anchor pins

`examples/screenshot.mjs` needs a viewport tall enough that no `html`/`mermaid` stage
is off-screen (`captureBeyondViewport` never paints one — see "Real mermaid node ids
are prefixed" and this file's own comments for the general shape). The obvious move is
`Emulation.setDeviceMetricsOverride` to grow the viewport to `document.documentElement.
scrollHeight` AFTER `Page.navigate` and the page has already wired itself up. That
silently mis-places every already-rendered anchor pin: growing the viewport changes
`window.innerHeight` (and, if a scrollbar disappears, the layout width by a few px too),
which fires a real `resize` DOM event, and `src/ui.mjs`'s `window.addEventListener
('resize', ...)` handler calls `refreshPins`, which recomputes every pin's position —
apparently before the resized layout has actually settled, since the result is not a
slightly-off position but a hardcoded `(10, 10)` fallback corner of the pin-layer for
every pin on the page. Measured directly: a mermaid pin anchored to the third node of a
four-node flowchart (`ref: 'Ready'`) reported `left: 433px; top: 32.75px` — dead center
of that exact node — before any resize, and `left: 10px; top: 10px` — the top-left
corner of the *first* node — after one. Visually this reads as "the pin is on the wrong
box," not as an error, so nothing about the symptom points at the resize.

The fix is to never call `setDeviceMetricsOverride` after the page has loaded at all:
set the final width/height/deviceScaleFactor once, BEFORE `Page.navigate`, so the page's
own initial layout and pin-wiring run once, correctly, with no resize event in the
picture. A generous fixed height costs nothing — captured clip regions are cheap
regardless of how tall the viewport nominally is — so `examples/screenshot.mjs`
gives the gallery round 20000, well past what that round needs, and the artifact
page its own 1000, the height a reviewer actually sees a full-frame page at.
Two heights means two full navigations, not one navigation plus a metrics change
partway through; the script reloads for the second shot for exactly that reason.

### A pin over an html stage arrives after the round flip, not with it

`goToRound` (src/ui.mjs) calls `refreshPins` synchronously off the class toggle, so a
pin on ordinary markup is on screen before the click handler returns. A pin anchored
inside an `html` stage is not: the stage is a sandboxed iframe, so the position comes
back from the stage agent script over `postMessage`, and the pin is built when that
answer lands. `examples/screenshot.mjs`'s round-1 shot used a fixed 1s settle sleep for
both, which held on an idle machine and lost on a busy one -- the same bytes gave
`selector matched nothing: .pin-layer[data-block-id="h1"] .anchor-pin` on one run and a
correct image on the next. Any driver that flips a round and then measures a stage pin
has to wait on the pin (`waitFor` there), never on a duration.

### Preview harness

There is no dev server for the rendered page. To eyeball UI changes, write a
throwaway script that calls `createBoard` / `addRound` / `renderBoardPage` and dumps
the HTML somewhere, then serve that directory over http — Chrome automation refuses
`file:` URLs. Do not serve out of `/tmp` on this machine: a stray `/tmp/inspect.py`
shadows the stdlib and breaks `python3 -m http.server`.

### A driven tab does not paint, and half the stage channel needs a paint

Driving that page through Chrome automation, the tab renders only while something asks
it for pixels. Between screenshots there is no rendering opportunity, so
`requestAnimationFrame` never runs, `ResizeObserver` never delivers, and a programmatic
scroll never fires its `scroll` event. Every stage report that hangs off one of those
— `height` first of all, and every `scroll` — simply does not arrive, and the parent
sits at its pre-report defaults (no `style.height` on a variant frame, no recorded
offset) looking exactly like a broken feature.

Take a screenshot to force the frame, then measure. Interleave one per step when a
sequence depends on reports landing between steps; a `setTimeout` of any length does
not substitute, because the wait itself is not a paint.

That workaround has since narrowed (measured 2026-08-12): the extension now parks its
MCP tab group in a zero-size hidden window (`outerWidth` 0, `visibilityState`
'hidden' permanently — AppleScript cannot even enumerate it, so no amount of
`activate` surfaces it). There, a forced screenshot still delivers a stage's FIRST
rAF-driven `height` report, but does NOT flush the `scroll` events a
programmatically-scrolled stage document has pending — every `scroll` report simply
never arrives, however many screenshots are interleaved, and `gif_creator` recording
forces nothing between actions either. Anything that needs the stage report LOOP
(scroll chaining, the wheel-release ledger) has to be watched in a genuinely visible
tab: `open` the board URL in the reader's own window and use human eyes, or assert
the loop in the stand-in and verify only the one-shot reports over automation.

Two more traps on the way into that hidden window: the extension's `navigate` tool
performs top-level navigations that do not attach cookies (the same URL fetched from
page context sends them fine), so a cookie-gated page 401s under `navigate` — set
`document.cookie` from page JS on the origin, then navigate with `location.href` from
inside the page. And Chrome refused both handoff and `document.cookie` writes for
`http://127.0.0.1` while accepting them for `http://localhost` — same daemon, same
jar; use `localhost` URLs for driven-tab work.

Separately: the extension's `computer` scroll action dispatches **no** `wheel` event —
it moves the scroll position programmatically. A capture-phase `wheel` listener on
`window` sees nothing while the page visibly scrolls. Wheel handling has to be driven
with a dispatched `WheelEvent` (which reaches listeners but is `isTrusted: false` and
performs no native scroll), so hit-testing — which element a real notch lands on over
a `pointer-events: none` iframe — stays a question only a human at the trackpad can
answer.

### Headless Chrome's scrollbars follow the Mac's Show scroll bars setting

Headless Chrome on macOS draws the scrollbar kind the Mac's "Show scroll bars" setting
(`AppleShowScrollBars`) asks for, so the same check sees different bars on different
Macs. Chrome 154 headless drew classic 15px bars where this was first measured. Chrome
155.0.8059.80 on jerry-m6 (2026-10-19), the setting unset ("Automatic", a trackpad Mac),
drew overlay ones: a frame's native bar measured 0px while the board's restyled one
(`::-webkit-scrollbar`, `src/styles.mjs`) still took 11px, and four rows of
`test/browser-check-stage-fold.mjs` (three Pull-out rows and Wide 100vh) stopped at their
own "no classic scrollbar" setup guard, on `main` too.

A check that measures a bar picks its kind rather than inheriting it. `withChrome`'s
`classicScrollbars` (`test/browser-support.mjs`) passes `-AppleShowScrollBars Always`:
macOS reads a `-key value` pair off any app's command line as a defaults override for
that process alone, and on the same Chrome 155 it drew classic 15px bars in the page and
in a sandboxed `srcdoc` frame. Two traps in passing it. Headless Chrome opens every bare
argument as a page and exits on two ("Multiple targets are not supported in headless
mode"), so `Always` replaces `about:blank`. And as a page it would be a lookup of the host
`always`, unless a file of that name sits in Chrome's working directory, which makes it a
local file. `hideScrollbars` (`--hide-scrollbars`) zeroes every bar instead, the restyled
one too. Tried and no help: a `CFFIXED_USER_HOME` holding a `.GlobalPreferences.plist`
with the key (still 0px).

A wide stage's sideways classic bar takes 15px out of its viewport, so a check of a
fitted height adds `innerHeight - clientHeight`, read inside the frame.

A classic vertical bar raised while a frame is short stays up after the frame grows, when
the content would overflow without it: a picture scaled to the frame's width is such
content. Measured in a strip's 1040px frame (2026-12-03): the box grew from 320px to 642px,
the bar stayed, and the 1280px picture drew 639.4px tall at 1023px wide, where the full
width draws 648.8px. Overlay bars never show it. Every stage the board draws whole, a
strip's screen in the viewer or any fitted or opened stage, is told `fit` and raises no
vertical bar (`applyWhole`, src/render.mjs); a folded one keeps its bar. A stage measures
its height with any bar it shows lifted for the reading (`measureHeight`), so an opened
stage's snapshot, taken while it stood folded beside its bar, is the height it draws at
once the bar goes. `test/browser-check-strip.mjs` holds its classic-bar rows in a second
`withChrome`, `test/browser-check-stage-fold.mjs` its Whole row.

### A sandboxed frame below the first screen paints blank in a screenshot

Headless Chromium's `Page.captureScreenshot` with `captureBeyondViewport` captures a sandboxed
`srcdoc` frame that sits wholly below the first screen as an empty box: a board's stage
(2026-10-29) and a downloaded round's script-free mock (2026-11-11) both looked unrendered
although each drew once in view, and `Page.printToPDF` of the same file drew it. Before a
full-page shot, raise the viewport to the page's full height
(`Emulation.setDeviceMetricsOverride`), or scroll each frame into view first. Such a frame is
not in the page target's `Page.getFrameTree` either (it runs out of process), so it cannot be
read from there.

### A stage below the fold reports no height in headless Chrome until it is scrolled to

Its frame may not lay out, so the board never hears a height and draws no fold. A browser check that
measures a tall stage scrolls it into view and waits for `.stage-folded` before it reads anything.

Whether it lays out depends on where the frame was when its document loaded. One that loads
shown, below the window's bottom, races Chrome's throttling: its first animation frame comes or
never does (2026-12-08, a mock at 1555px of a 900px window: 2 of 3 reported on the page's own
load, before ADR 164 and after it, and 1 of 3 filled at a round's flip). One that loads in a
round off screen and is then shown below the bottom never reports (6 of 6, and 3 of 3 before
ADR 164, whose page loaded every round's stages hidden): no animation frame,
no ResizeObserver delivery, `__cbStageContentH` unset until it is scrolled to. A message still
reaches it and a read forces its layout, so Download round posts it `height` and waits.

Since ADR 164 a round off screen is served held and filled at its flip, so its stages load shown
and the race decides. `test/browser-check-download.mjs`'s below-the-bottom row read 0 at 1415px
of a 900px window before it (2026-11-12) and 1100 after, failing 3 runs of 3. It now pauses the
flip's fill (`Fetch.enable` on `?stages=`), flips away, lets the fill land in the hidden round and
flips back: the fill answered after the reader left, as on a slow daemon.

Shown again, the hidden-loaded frame must be below the bottom in its very first layout. In a 900px
window that layout put the wide mock's top at 955px in some runs and at 894px, 6px inside the
window, in others (read in the click's own task, 2026-12-08). Those runs reported 1100, 2 of 10 at
the verifier and 2 of 10 here, each after a `positions` message the mock sent from 894px. So the
check flips back in a 600px window, waits for the diagram, then restores 900: 10 of 10 read 0. It
waited for the first mock's report there too, until 2026-12-22: that mock stands at 800px, under
the 600, so its report ran the same race and about 1 run in 11 waited for good. A check that needs the report without a download calls
`scrollIntoView()` on the block first.

A stage that was `display: none` (a strip screen the viewer hides) reports nothing at all, and
one just laid out can answer a `height` ask before its new size reaches it, measuring at zero
width; the board drops that answer. Ask again until it answers (`askStageHeights`, 2026-12-03:
one ask lost most runs).

A new box does not mean a new report. A mock sized by its content has nothing to observe when its
frame grows, so it reports nothing, and the confirm repeat of its last report can land before or
after the box moved. Two reports alone cannot say which box one was measured at: that is why a
report carries `view` and the viewer asks after each growth (`holdStageEcho`, 2026-12-03).

### `Runtime.evaluate never answered` is as often a wait as a frozen page

`until` and `quiet` (test/browser-support.mjs) evaluate a promise, so one the page never keeps ends
as a DevTools command that got no answer, the words a hung renderer would give. Tell them apart
from outside: ask the same session for `1`, and read the renderers' CPU (`ps`, `sample`). In
`browser-check-download.mjs`, 18 of 144 runs stood so for 9 s or more, four side by side on a loaded Mac
(2026-12-22), each with every renderer asleep at 0% and the page answering at once: 13 waited for
the height of a stage under the window's bottom (the entry above), which came 13 to 24 ms after it
was scrolled to, and 5 for a quiet moment read while a weight of Inter was loading, the one state
whose end told nobody. Such a wait now names what it waited for.

It can also be a fault of the page that looks like a hang: once in the 144 runs after those two were
mended, and in 2 of 1,440 loads of the same board, a strip's screen stood at 320px for good. Its
stage had said its height before the board's script listened, and nothing had it say so again.
Holding `ui-*.js` back 1.5 s (`Fetch.enable`) showed it 3 times of 3, where a loop would have needed
hundreds of runs.

### A press just after a scroll goes to what stood there before

A mock's frame runs in a process of its own, and the browser decides which process a press goes to from
the last places it was told of. Just after a scroll, or a load, those are the old ones: the press goes
to the page, which reports it on the frame's element, and the mock hears only the release. The mock says
a hover then too, at the release, so a hover is no proof that the press arrived. Chrome 157 headless
(2026-12-24): a press sent straight after `scrollIntoView` was lost in every page tried, 30 by mouse and
10 by finger; after a quiet moment (`tab.quiet()`) in none of 200 pages on an idle Mac and 2 of 360 on a
loaded one. A reader never presses that soon. `pressMock` (`test/browser-support.mjs`) moves the mouse
there until that very mock hears it, and then presses once: 0 lost of 220 presses with no wait at all.
That the page hears nothing is no proof, since another mock may have stood there. Pressing again until
something opens hides a press that did land and opened nothing.

A press also lands beside its target when the mock has not fitted yet (2026-10-19, 2026-12-24). A mock
shorter than the frame's first 320px shrinks only after `STAGE_SETTLE_MS` (`src/ui.mjs`), one below the
window grows once it has been scrolled to, and either moves what is under it. Three equal reads 150ms
apart do not catch it, and `clientHeight > 200` is true of the 320px too. Wait for the `style.height` of
every mock on the page (`mocksAtHeight`), or press a mock taller than 320px once its own is set
(`stageOrigin` in `test/browser-check-video.mjs`).

### The stand-in has no `contains()`

`test/dom-stand-in.mjs` elements carry no `contains()`: client code a node check drives asks for
containment with `closest`. They carry `remove()`, a serialising `innerHTML` and an empty
`document.styleSheets`, enough for `exportRoundContent` to make a round's file in a node check
(`test/check-held-stages.mjs`'s Download row) once the check routes `DOMParser` to `parseHTML`.
The file's layout and print are `test/browser-check-download.mjs`'s.

### The pomodoro master switch navigates the tab

Turning it reloads the page under a driven tab, so the rest of that tab's script runs against the
next page. Set `enabled` over `POST /api/pomodoro/settings` and open a new tab.

---

## The check suite's own shapes

- [A client script that parses is not a client script that is on the page](#a-client-script-that-parses-is-not-a-client-script-that-is-on-the-page)
- [A loader that skips `themeBootScript` finds `#theme-toggle` dead](#a-loader-that-skips-themebootscript-finds-theme-toggle-dead)
- [Finding the real `<style>` tag in rendered bytes](#finding-the-real-style-tag-in-rendered-bytes)
- [A block-comment stripper needs to know about regex literals, not just strings](#a-block-comment-stripper-needs-to-know-about-regex-literals-not-just-strings)
- [A rendered page contains every comment's text twice, so "it must not render" cannot be grepped](#a-rendered-page-contains-every-comments-text-twice-so-it-must-not-render-cannot-be-grepped)
- [A fixture board holding one `html` block and nothing else is a PAGE board](#a-fixture-board-holding-one-html-block-and-nothing-else-is-a-page-board)
- [A `check-mcp.mjs` fixture with no question block no longer blocks on `/wait`](#a-check-mcpmjs-fixture-with-no-question-block-no-longer-blocks-on-wait)
- [Every read is gated, so every HTTP check needs a credential](#every-read-is-gated-so-every-http-check-needs-a-credential)
- [`execFileSync` deadlocks against an in-process daemon](#execfilesync-deadlocks-against-an-in-process-daemon)
- [`writeDoc` defaults to the REAL board home, so a check that calls it without one clobbers the reader's pomodoro state](#writedoc-defaults-to-the-real-board-home-so-a-check-that-calls-it-without-one-clobbers-the-readers-pomodoro-state)
- [A mutation helper that restores with `git checkout` eats uncommitted work](#a-mutation-helper-that-restores-with-git-checkout-eats-uncommitted-work)
- [A block's id is kind-locked, permanently](#a-blocks-id-is-kind-locked-permanently)
- [A check that closes a tab and immediately posts is racing the daemon, and the race only turns over under CPU load](#a-check-that-closes-a-tab-and-immediately-posts-is-racing-the-daemon-and-the-race-only-turns-over-under-cpu-load)
- [A machine-identity sweep cannot be `includes(os.hostname())`](#a-machine-identity-sweep-cannot-be-includesoshostname)
- [A comment-only edit to src/ui.mjs can still break check-sample-board.mjs](#a-comment-only-edit-to-srcuimjs-can-still-break-check-sample-boardmjs)
- [A `new Function` harness inherits the host's globals, so a `typeof` guard can pass for the wrong reason](#a-new-function-harness-inherits-the-hosts-globals-so-a-typeof-guard-can-pass-for-the-wrong-reason)
- [A fixed flush sleep is a bet on node's loopback latency, and node 26 lost it](#a-fixed-flush-sleep-is-a-bet-on-nodes-loopback-latency-and-node-26-lost-it)
- [A copied homebrew node binary dies before main](#a-copied-homebrew-node-binary-dies-before-main)
- [The header checks read stylesheet text, so phone rules and safe-area insets have one shape](#the-header-checks-read-stylesheet-text-so-phone-rules-and-safe-area-insets-have-one-shape)
- [A Flow line asserted on a live tab can be the server's](#a-flow-line-asserted-on-a-live-tab-can-be-the-servers)

### A Flow line asserted on a live tab can be the server's

`openFlowTab` (test/check-missions-view.mjs) runs the real `indexScript` over the served
page, and its first repaint throwing leaves every line as the server drew it: `patchMissionViews`
swallows the error to keep the page. So a helper `flowParts` calls that never reached
the page script (src/track-bar.mjs's `trackStopsScript`, spliced before it) passes every
assertion on that tab. A check that the page script draws a line asserts a change only a
repaint can show: write, push the stream's `missions` event, then read the line.

### The header checks read stylesheet text, so phone rules and safe-area insets have one shape

`check-header-condense` takes everything from the sheet's first `@media (max-width: 560px)` to its
end as the narrow block, so phone rules go in it or in a later 560px block after it (the phone header's own sits last). The pinned fixed chrome is
matched by the text of its `left`, `right` and `bottom`, so a `env(safe-area-inset-*)` goes in as
margin or padding, never into those. A `flex-wrap` row in a `left: 50%` fixed box
wraps at half the window unless it has `width: max-content`.

### A client script that parses is not a client script that is on the page

`src/indexpage.mjs`'s `indexScript` used to be checked exactly one way: extract the
string, run it through `new Function('document', 'setInterval', indexScript)` against a
minimal stand-in, and confirm it parses and behaves once invoked directly. That proves
the script is valid in isolation — it proves nothing about whether `renderIndexPage` ever
puts it on the page. Deleting `<script type="module">${indexScript}</script>` from
`renderIndexPage`'s returned markup left every check in the file green. Fixed by a second,
separate check asserting the STRING IDENTITY of what `renderIndexPage` embeds against
`indexScript` itself, on top of (not instead of) the in-isolation one.

Worth checking on any file that exports a string meant to be *embedded* somewhere
(`indexScript`, `stageAgentScript()` in `src/render.mjs`, `ui` in `src/ui.mjs`): a check
that the string is well-formed is not a check that the assembly step uses it.

### A loader that skips `themeBootScript` finds `#theme-toggle` dead

`test/support.mjs`'s `loadBoard` runs exactly one script unless it is passed `theme`:
`src/ui.mjs`'s `ui`, or the `script` it is handed. `test/check-archive.mjs` calls it
without `theme`, and its local `loadArchive` runs only the script the archive itself
names, against the real file bytes. That is
enough for every check that does not depend on `src/theme.mjs` (readonly, pins,
gestures). But `#theme-toggle`'s click handler and the pre-paint `data-theme` attribute
are both wired by `themeBootScript`, not `ui` — a real page runs the boot script first
(inline, ahead of the stylesheet `<link>`) and `ui` second (the deferred sibling script,
ADR.md entry 70), so a check that only
runs `ui` finds `#theme-toggle` in the markup and not disabled, and nothing happens when
it is clicked, since no listener was ever attached. Proving the theme control works *in
the archive* needs a loader that runs both scripts in that order (`test/support.mjs`'s
`loadArchiveThemed`).

### Finding the real stylesheet in rendered bytes

**Superseded by ADR.md entry 70, and kept only as the reason the current shape is easy.**
A page no longer carries its CSS at all: it names a bare sibling stylesheet, so a check
that wants the real bytes reads that file beside the archive rather than digging a
`<style>` block out of the HTML. `extractStyleBlock` is deleted. What follows is why the
old extraction was hard, so nobody reinvents it for a page written before the change.



A check that wants to test the cascade against the ACTUAL bytes on disk (not the
in-memory `styles` export) has to locate the real `<style>...</style>` block inside a
fully rendered page first. The obvious `/<style>([\s\S]*?)<\/style>/` is unsafe: both
`src/theme.mjs`'s `themeBootScript` and `src/styles.mjs`'s own `styles` string contain the
literal words `<style>` inside their own comments, and both land, as rendered text,
BEFORE the one true opening tag — while there is exactly one real `</style>` in a page.
So a non-greedy regex from the first match captures the ENTIRE boot script and `ui`
module script as "CSS" (confirmed: ~43KB of client-script text, not ~7KB of real CSS).
`lastIndexOf('<style>', closeIdx)` is not safe either, because `styles`' own comment also
contains the substring, landing between the true opening tag and the close. What works:
locate the structural adjacency `src/render.mjs`/`src/indexpage.mjs` both emitted,
`` </script>\n<style> `` — a shape no comment's prose reproduces. Only `src/indexpage.mjs`
still emits it; a board page written since entry 70 has no `<style>` block to find.

### A block-comment stripper needs to know about regex literals, not just strings

`stripJsComments` strips comments from raw emitter source before `test/check-pure.mjs`'s
orphan-class check runs (a class named only in a doc comment must not satisfy it), but a
naive `//`/`/* */` scanner is unsafe here for two independent reasons. These files ARE
the client-script template literals (`ui`,
`stageAgentScript()`, `themeBootScript`) — real code, not comments, so a scanner blind to
string/template-literal boundaries could mistake a comment-shaped sequence inside one of
those strings for an actual comment and eat real code. And separately,
`test/fixtures/markdown-pre-marked.mjs`'s bold/italic regex
(`.replace(/\*\*([^*]+)\*\*/g, ...)` — the pre-`marked` scanner this repo used to ship
in `src/markdown.mjs`, before ADR 62 vendored a real parser) has a body which, read
blind to regex syntax, contains escaped asterisks immediately followed by the regex's
closing slash: exactly the sequence that closes a block comment. `stripJsComments` tracks
string/template-literal boundaries AND uses the standard "does the previous significant
token complete a value" heuristic to tell a regex literal's opening `/` from division.

### A rendered page contains every comment's text twice, so "it must not render" cannot be grepped

`renderBoardPage` inlines the whole board as JSON in `<script id="board-data">` (that is
what the client hydrates from, and what makes an archive standalone). So the text of a
comment the page deliberately does NOT render is still in the page's bytes —
`pageHtml.includes('...')` is true either way, and an "it must not render" assertion
written that way passes before the change and fails after it, for the wrong reason. Assert
over the parsed DOM instead — `document.querySelectorAll('.comment-item')` and read
`textContent`. Applies to any "the page must not show X" check where X is carried in the
board document: block text, answer choices, notes, block ids.

### A fixture board holding one `html` block and nothing else is a PAGE board

`isPageBoard` (`src/render.mjs`, ADR.md entry 33) infers the page-board layout from the
board's shape, so the most natural "a board with a stage on it" fixture —
`createBoard({ blocks: [{ kind: 'html', html: MOCK }] })` — no longer renders a stage in
a column. It renders the artifact at viewport size with no kicker (so no `.comment-btn`), no
`.pull-out` (nothing to open: the stage already fills the window), and the send bar hidden.

This presents as a null-dereference in the *setup* of checks about full size
(`document.querySelector('.html-block .pull-out')` returning null), pointing nowhere
near the layout rule that actually causes it. Any check about a stage's kicker, its
Pull-out, or the send bar beside it needs a SECOND block in the fixture (a one-line
`markdown` block is enough) to stay an ordinary board. Same class of trap as the
`check-mcp.mjs` entry below: a fixture's *shape*, not its content, decides which code
path it exercises.

### A `check-mcp.mjs` fixture with no question block no longer blocks on `/wait`

`ask`'s return condition is derived from the round's own blocks (PROTOCOL.md: a round
carrying a question block blocks until submit, a content-only round returns the instant the
post succeeds). So any check meant to exercise `blockingWait` — a timeout path, a
restart-reattach, a cancellation — MUST include at least one `kind: 'question'` block among
what it posts, or the call returns immediately with `status: 'posted'` before ever reaching
`/api/board/:id/wait`, and an assertion on `result.status === 'timeout'` (or any other
blocking-path outcome) fails for a reason having nothing to do with the mechanism under
test. A fixture's *shape*, not just its content, decides which return path a check
exercises.

### An un-aborted `/wait` outlives the assertion that gave up on it

`Promise.race([fetch(.../wait), timeoutPromise])` reads like a ceiling and is not one: the
losing `fetch` is still an open socket, and the daemon behind it goes on polling for the
full 50-minute cap. Node then refuses to exit while that handle is alive, so a check whose
assertion has already FAILED still runs to `test/run.mjs`'s 180s deadline (or, alone with
output piped, produces nothing for fifty minutes) -- the failure is real but the presentation
says "hang", which points at the wrong thing entirely. Measured while ablating the abandoned-
round exit from `waitForRound`.

Race an `AbortController` signal in and `abort()` it as soon as the race settles, before the
assertions run -- `test/check-http.mjs`'s wall-clock-ceiling and abandoned-round checks both
do. The same applies to any second `/wait` later in the check: it is only unreachable
because an earlier assertion threw, which is not a property to rely on.

### Every read is gated, so every HTTP check needs a credential

Since the read gate landed (`SECURITY.md` "Every route requires a credential"), a plain
`fetch('/b/:id')` from a check gets 401. `test/check-http.mjs` and
`test/check-anchor-robustness.mjs` each shadow the global `fetch` at module scope with
`test/support.mjs`'s `secretFetch`, a wrapper that adds the secret header
(`const fetch = secretFetch(SECRET)`), so the hundred-odd requests that are *not* about
the credential keep reading as they did. If you add a check that stands up a daemon, do
the same, or send `x-claude-board-secret` by hand.

Anything that deliberately speaks as an unauthorized caller must NOT go through that
wrapper: use `test/support.mjs`'s `rawRequest`/`rawGet`, or the unwrapped global `fetch`
that `test/check-http.mjs` keeps as `rawFetch` and hands `secretFetch` as its base, which
send exactly the headers they are given. Two paths never go through the wrapper at all:
`test/support.mjs`'s `openSseClient` sends the header only when handed `secret`, and a
bare `http.request` (the hang-up-mid-wait check) needs it spelled out.

### `execFileSync` deadlocks against an in-process daemon

Several checks start the daemon with `startServer` inside the check's own process. A
synchronous spawn (`execFileSync`, `spawnSync`) that talks to that daemon blocks the
event loop the daemon needs to answer, so the child times out and the check fails with
"daemon is not reachable" — a message that names the wrong problem entirely. Use
`promisify(execFile)` and `await` it. The install checks (`test/check-install*.mjs`) get away
with `spawnSync` because their daemon is a separate process.

### An orphaned grandchild holding a `spawn`'s pipes makes the whole check file hang, silently

A check that `spawn`s a process which itself forks children — `test/check-launcher-menubar.mjs`
runs `bin/launcher.c`, which forks node and the `--menubar` item — has to kill the
grandchildren, and has to enumerate them BEFORE killing their parent. SIGKILL is the one
stop the launcher cannot clean up after, so anything still listed as its child a moment
later has already been reparented to launchd and is unfindable by `pgrep -P`.

The symptom is not a stray process, which would at least be visible. It is node itself
refusing to exit: the orphans still hold the stdout/stderr pipes the `spawn` created, so
those streams never see EOF, they stay as active handles, and the check file hangs after its
last assertion — under `test/run.mjs` that is a 180s timeout, and run alone with output
piped anywhere it is a command that produces **no output at all**, because the pipe never
closes. Nothing in that presentation points at processes. Enumerate, kill the parent, kill
the enumerated strays, and `destroy()` both streams for good measure.

`kill(pid, 0)` cannot help here either: it answers "still there" for a zombie as happily as
for a live process, so a check asserting that a child was *reaped* has to ask `ps -o stat=`
and compare against `''`, not `'Z'`. (Ablation, measured: revert `bin/launcher.c`'s
`waitpid(-1, …)` to `waitpid(pid, …)`, kill the item, and `ps` reports `Z` for as long as the
job runs.)

### `writeDoc` defaults to the REAL board home, so a check that calls it without one clobbers the reader's pomodoro state

`writeDoc(doc, home = boardHome())` (`src/pomodoro.mjs`). The second parameter is where the
whole safety of that function lives in a test: every check in `test/check-notify.mjs` that
uses it passes a `mkdtempSync` directory, and one that forgets writes straight into
`~/Library/Application Support/claude-board/pomodoro.json`, i.e. the reader's own settings
and whatever timer they had running.

It fails silently in both directions. Pass the wrong SHAPE too (a bare settings object
instead of `{ settings, cycle, cycleDate, timer }`, an easy slip since `DEFAULT_SETTINGS`
is exported right beside `writeDoc`) and nothing throws: the file is written, `readDoc`
cannot find a `settings` key, its normalise path hands back `defaultDoc()`, and the daemon
carries on looking healthy while every setting the reader chose is gone.

Two habits, either of which is enough: give every `writeDoc` in a check an explicit temp
`home`, and assert against `readDoc(home)` rather than trusting the write. If a check does
not need daemon state at all, prefer asserting the property structurally —
`notifyTest.length === 0` says "reads no settings" more directly than seeding a document
to prove it ignores one.

### A pomodoro fixture dated with `localDateStr` passes all day and fails before dawn

`cycleDate` names the **pomodoro day** (05:00 to 05:00 local, ADR 67), not the calendar
date, and `readDoc` rolls anything belonging to a day that has ended: timer to `null`,
cycle to `0`. So a fixture seeded `cycleDate: localDateStr(Date.now())` — the obvious
spelling, and what every pomodoro check used before that ADR — is a document from
*yesterday* for the five hours after midnight, and the check that reads it back finds no
timer. Between 05:00 and midnight it is correct, which is to say the suite is green every
time anybody looks at it. Seed `cycleDate: pomodoroDay(now)` instead.

The same trap with a longer fuse: a check that seeds a document and then asserts against
`readDoc` at the real `Date.now()` is fine unless the suite happens to straddle 05:00.
Anything driving an injected clock should pass it to `readDoc(home, now)` as well —
that parameter exists so a check's "now" is one value, not two.

### A mutation helper that restores with `git checkout` eats uncommitted work

Ablation testing means mutate, run, restore — and the obvious restore is
`git checkout -- <files>`. That silently discards *any* uncommitted change to those
files, including the very edits under test. The failure is quiet and reads like a
result: the first mutation reports its expected failure, and every mutation after it
reports **nothing**, because the check file holding the new assertions was reverted
along with the source. "No output" looks like "no finding" rather than like "the
checks are gone".

Commit before mutating. Then `git checkout` restores to a tree that still contains
the work, and the helper is safe to loop. If the work genuinely cannot be committed
yet, copy the files aside and restore from the copies — never from git. Cheap tell
that this has happened: the ablations after the first all come back clean. Real
ablations rarely do.

### A block's id is kind-locked, permanently

`src/board.mjs`'s `resolveBlockId` rejects any incoming block whose `kind` doesn't
match its `id`'s own kind-letter prefix (`{id:'h1', kind:'markdown', ...}` throws
"does not start with the 'h' letter"), on every `normalizeBlock` path `amendRound`
uses. So "replace this block with a different kind at the same id" is NOT
constructible through `amendRound`/`addRound` at all — a block's kind is fixed
forever once minted. If a fixture needs that shape anyway (e.g. testing a
resolver's own defensive guard against it), splice a properly-normalised block
from a throwaway `createBoard` directly into `board.blocks[i]`, id overwritten by
hand — don't fight `amendRound` for it, it will always throw.

### `POST /api/board` into an open question round amends it, so a check cannot mint round 2

`handlePostBoard` amends the latest round in place when it is still `open` AND asks
something (a question block anywhere in it, nested included). So the obvious way to
build a two-round board in a check —

```js
const { boardId } = await postRound(port, { title, blocks: [QUESTION('a?')], cwd });
await postRound(port, { boardId, blocks: [QUESTION('b?')] });   // still round 1
```

leaves the board with ONE round and a second question glued into it. Nothing fails;
the response even comes back `{ round: 1 }`, which is easy to read past. Every
assertion about "a different round" then quietly asserts nothing.

To mint real round numbers, open the board with an **awaited page round** instead —
one `html` block plus `wait: true` (ADR entry 45). It is Awaited (so it strands, and
counts on the index) but asks no question, so the next post takes the `addRound` branch
and becomes round 2. `test/check-stranded.mjs`'s `waitingArtifactBoard` is that helper.
Note `wait: true` alone is not enough: `mintAwait` requires `isPageRound`, which is one
`html` block and nothing else — a markdown block with `wait: true` is not awaited at all
and strands nothing.

### A check that closes a tab and immediately posts is racing the daemon, and the race only turns over under CPU load

`tab.req.destroy()` hangs up the *client*. The daemon removes that subscription from
`createSseHub`'s `subs` in `handleEvents`'s cleanup, which runs from the response's own
`close` **listener** — so between the two there is a window where the hub still holds an
entry no browser is on the other end of. Anything the daemon decides from "is anybody
watching" inside that window decides it wrongly.

Measured while landing ADR 91: `node test/check-stranded.mjs` alone passed 3/3 and a
40-iteration targeted probe reproduced it 0/40, on an idle machine. Under CPU contention
(`for i in $(seq $(sysctl -n hw.ncpu)); do node -e 'busy loop' & done`) the same file
failed on the first run, every time, at `criterion 3: a round landing on a board whose tab
is open but hidden` — the check whose predecessor closes a stream and which then posts a
content-only board. So "it passes locally" is worth nothing here; **run the suspect file
under load before believing a timing fix**, and treat a check that fails only in CI as this
shape until proved otherwise.

The daemon-side fix is not to sleep: the socket is already observably dead in that window.
`res.socket.writable` goes false in the same turn the socket is torn down, strictly before
any close listener runs, so a reader that asks "can I still write an event to this?"
(`createSseHub`'s `anyWatcher`) sees the truth where `subs.size` does not. Backpressure
does not confuse it — a full write buffer leaves `writable` true and returns false from
`write`. What is left is only the genuine window between a tab vanishing and this machine's
TCP stack hearing about it, which nothing local can close.

### A machine-identity sweep cannot be `includes(os.hostname())`

The obvious way to check a committed artifact for leaked machine identity is
`committedText.includes(os.hostname())`. It fails in both directions at once.

False positives: a short hostname is an ordinary word. On a machine whose hostname
is the macOS default (three characters, vendor-shaped), an html-stage mock's CSS
font stack — `-apple-system, BlinkMacSystemFont, ...` — trips the sweep for
reasons unconnected to machine identity.

False negatives, the worse half: the check only ever runs where the identity it
looks for is the identity present. On CI the account is `runner` and the hostname
is the runner's, so an artifact carrying the author's name sails past — and
`os.hostname()` returns the fully-qualified `.local` form, which does not match
the bare ComputerName that a leak would actually carry.

So the sweep matches *shapes* instead (`test/check-sample-board.mjs`,
`IDENTITY_PATTERNS`): home-directory paths, `$HOME`, `/var/folders`, email
addresses, `.local` hostnames. Those are machine-independent, so the check means
the same thing on every machine, and the `.local` pattern catches any host's
hostname rather than only the one it is running on. The residual gap is a
hand-typed literal name in a fixture, and the byte-identity check next to it is
the real backstop for anything machine-derived: content that varies by machine
cannot survive a regeneration comparison anywhere but the machine that made it.

### A comment-only edit to src/ui.mjs can still break check-sample-board.mjs

`ui` (src/ui.mjs's export) is the parent-side script's own source, embedded
verbatim into every rendered board page inside a `<script>` tag — not
recompiled, not summarized, the literal file text. `examples/sample-board.html`
is a committed byte-identity fixture built from that same render path, so a
change to src/ui.mjs that touches not one line of *behaviour* — adding a
sentence to a comment, say — still changes the committed HTML's bytes and
fails `check-sample-board.mjs`'s "byte-identical to the committed sample" check.
src/render.mjs's design comment (the one this file's own `stageAgentScript`
lives under) is NOT embedded the same way — only the returned template literal
is — so a comment edit there is inert for this purpose. The fix, same as any
other genuine drift: `node examples/sample-board.mjs`, then diff the result to
confirm the only change is the one you made.

### A `new Function` harness inherits the host's globals, so a `typeof` guard can pass for the wrong reason

`new Function('document', 'setInterval', src)` gives the script exactly the names you
listed — and then, for every name you did NOT list, the global scope of the node process
running the check. Both client scripts guard their SSE subscription with
`typeof EventSource === 'undefined'` (`initIndexStream` in `src/indexpage.mjs`,
`src/ui.mjs`'s board stream), which is correct in a browser and silently load-bearing
here: the narrow harnesses take the early return only because the node build in use has
no global `EventSource`. Node has shipped one behind a flag since 22.x. Unflag it and
those harnesses stop skipping — they construct a real `EventSource` against the RELATIVE
url `/api/events`, which throws, and the check dies for a reason that has nothing to do
with what it was testing.

Reproduce it in one line, without waiting for a future node:

```
node --import /tmp/es-preload.mjs test/check-pure.mjs
# where the preload does: globalThis.EventSource = class { constructor(u) { throw new Error(u); } };
```

The fix is to DECLARE the name and never pass it — `new Function('document', 'setInterval',
'EventSource', src)(doc, fakeSetInterval)` binds it to `undefined` inside the scope, so the
guard fires by the check's choice rather than by the interpreter's build options. Done for
every site that runs `indexScript`, and since done for every site in this suite that runs
`ui`/`themeBootScript` too. A check that drives a real page's stream gets a stand-in
passed as that same declared argument instead: `test/support.mjs`'s
`loadBoardWithEventSource` (and `loadBoard`'s `EventSource` option) does it for a board
page, and `loadIndexAgainstDaemon`'s `stream` option for the index page.

What holds the line now that both are done: `test/check-harness-globals.mjs`, a static check
scanning every `test/*.mjs` file's own source for two shapes — a `new Function(...)` call
whose body is a bare identifier (`ui`, `indexScript`, `themeBootScript`, ...) but that does
not declare `'EventSource'` among its parameters, and any surviving
`globalThis.EventSource = ` assignment (the shape this fix eliminated; a declared parameter
shadows the global, so a stand-in left there stops arriving the moment the site is
converted). Either shape reintroduced fails the suite by file and line, at the moment it
lands, with no preload required to notice.

The general shape, worth suspecting anywhere: a check that passes because of what the
interpreter does or does not expose is not passing. If a script under test reads a global
you did not name, name it.

### A fixed flush sleep is a bet on node's loopback latency, and node 26 lost it

`test/check-index-live.mjs` and `test/check-pomodoro-page.mjs` run a real page script
against a real daemon on 127.0.0.1, so "the page has finished reacting" used to be a
fixed sleep (60ms and 50ms) after each action — generous against the single-digit-ms
round trips node 22/24 deliver. Node 26 intermittently takes 45–75ms for the same
loopback fetch (and the tail lands in the BODY read, after the response promise has
already resolved), so whichever check happened to draw a slow request failed, a
different one each run. CI never saw it while the matrix stopped at 24; a homebrew
machine on 26 saw it constantly.

The fix is `fetchSettler` (test/dom-stand-in.mjs): the fetch wrapper that
`test/support.mjs`'s `loadIndexAgainstDaemon` installs tracks every request from send
to last body byte (it buffers the body and hands the page a pre-read `Response`, so
`r.json()` costs a microtask instead of untracked I/O), and each file's `settle()`
(`const settle = () => settler.settle()`) drains every in-flight request, then hops one
macrotask so the page's own `.then` chain (including a chained re-fetch,
`oneAtATime`'s replay) is either finished or back in the tracked set. No duration appears
anywhere, so there is no margin to lose.

`settle` is not `test/support.mjs`'s `flush`. `flush` hops a fixed count of macrotasks so
a stubbed engine's promise chain lands (a mermaid stand-in's `run`); it tracks no request,
so it is never the wait for a page talking to a daemon.

Two shapes to keep straight when touching those files:

- A check that WANTS an unanswered or failing fetch stubs `globalThis.fetch` by hand,
  bypassing the wrapper — its promise is deliberately untracked, and `settle()` must
  not (and does not) wait on it.
- `test/check-install-doc.mjs`'s settle-then-sample loops had the same bet in a
  different coat: a 1s wall-clock window of 50ms-spaced samples "obviously" yields ~19,
  and its `samples >= 5` sanity floor failed when each sample's round trip ran slow.
  The floor is part of the property, so it now extends the window
  (`while (elapsed < 1000 || samples < 5)`) instead of hoping.

### A copied homebrew node binary dies before main

Homebrew's node (26.x formula, Apple Silicon) is no longer self-contained: it links
`libnode` as `@rpath/libnode.147.dylib` with `LC_RPATH @loader_path/../lib`. Copy the
binary anywhere without an adjacent `../lib` and dyld aborts it before `main` —
`--version` prints NOTHING to stdout, and the abort note goes to stderr. install.sh
then reports `could not read a version from '...' (got: nothing)`, which reads like a
broken install rather than a broken fixture.

`test/check-install.mjs`'s rebuild-on-changed-node check used to `cpSync(process.execPath)`
to mint "a node at a different path"; on CI's official builds (static) that works, on
homebrew it cannot. The fixture is now an exec wrapper (`#!/bin/sh` + `exec "$real" "$@"`),
which is all the test ever needed: a real node ANSWERING at a different path, so the
path bakes into the launcher and forces the rebuild. The same trap awaits anything else
that relocates a node binary instead of pointing at it.

---

## launchd, TCC and the app bundle

- [macOS TCC gates the daemon by *application*, and launchd's application is not yours](#macos-tcc-gates-the-daemon-by-application-and-launchds-application-is-not-yours)
- [A missing launcher bundle wedges launchd at `exit 78` and `kickstart` cannot fix it](#a-missing-launcher-bundle-wedges-launchd-at-exit-78-and-kickstart-cannot-fix-it)
- [A bare `kickstart` no longer picks up a source edit — only `./install.sh` does](#a-bare-kickstart-no-longer-picks-up-a-source-edit--only-installsh-does)
- [A carried-forward `ref_roots` record widens itself back to today's defaults on every install](#a-carried-forward-ref_roots-record-widens-itself-back-to-todays-defaults-on-every-install)
- [Where the clone lives silently sets the installer's health budget, and the checks pay it](#where-the-clone-lives-silently-sets-the-installers-health-budget-and-the-checks-pay-it)
- [`lsregister` records are permanent, share a bundle id, and a dead one is a "damaged app" dialog on repeat](#lsregister-records-are-permanent-share-a-bundle-id-and-a-dead-one-is-a-damaged-app-dialog-on-repeat)
- [A copied platform binary is SIGKILLed on exec from inside a `.app`, wherever the copy lives](#a-copied-platform-binary-is-sigkilled-on-exec-from-inside-a-app-wherever-the-copy-lives)
- [An unanswered Automation prompt hangs `osascript` for as long as it is unanswered, and killing it under the prompt records nothing](#an-unanswered-automation-prompt-hangs-osascript-for-as-long-as-it-is-unanswered-and-killing-it-under-the-prompt-records-nothing)

### macOS TCC gates the daemon by *application*, and launchd's application is not yours

A LaunchAgent gets no folder access by inheritance the way a process started from
Terminal does. If the plist runs `/opt/homebrew/bin/node bin/daemon.mjs`, the
application macOS is deciding about is **node**, and every read under `~/Documents`,
`~/Desktop` or `~/Downloads` comes back **EPERM** — which surfaces on the board as
`cannot read <path>: EPERM` and looks exactly like a missing file. A clone that lives
in one of those three folders cannot even start: `bin/daemon.mjs` is itself a gated
read. (`./install.sh` is what takes a code change here, kickstart or no — see "A bare
`kickstart` no longer picks up a source edit" below.)

Why the daemon runs from a signed app bundle rather than granting node directly, the
fork-not-exec requirement, and the rebuild-revokes-the-grant trap are all `SECURITY.md`'s
territory now — "What the launcher bundle is for" through "The code the bundle runs". Read
those first.

Two probes worth keeping here:

- **Diagnose from a throwaway LaunchAgent, not your shell.** The same node, the same
  flags and the same file behave differently under launchd than under Terminal, and
  testing from the shell will tell you everything is fine.
- **`readdir` on `~/Library/Application Support/com.apple.TCC`** is a cheap probe for
  whether a process holds Full Disk Access — it is FDA-only, so EPERM there alongside
  a successful read of `~/Documents` means the narrow folder grant is present and FDA
  is not.

### A missing launcher bundle wedges launchd at `exit 78` and `kickstart` cannot fix it

The LaunchAgent's `ProgramArguments` is a single path into a bundle the installer
compiles: `~/Applications/claude-board.app/Contents/MacOS/claude-board`. If the plist
exists but that bundle does not, launchd cannot exec anything and parks the job:

    state = spawn scheduled
    runs = 3
    last exit code = 78: EX_CONFIG

`EX_CONFIG` here is launchd's, not the daemon's — do not go looking for it in
`bin/daemon.mjs`, which never exits 78. The daemon's own logs are no help either: the
last lines in `~/Library/Logs/claude-board/daemon.err.log` are an ordinary clean
shutdown from whenever it last ran successfully, which reads like a healthy service
and is not. Page-side, this presents as a bare **`Error: Failed to fetch`** in the
board tab and an `ask` call that posts nothing — treat "Failed to fetch" from a board
as "check the daemon is running" before anything else.

`launchctl kickstart -k gui/$(id -u)/claude-board` does **not** revive it, and worse,
it blocks: it waits for a service that will never come up, so it looks like a hang,
and `runs` does not increment. The fix is `./install.sh`, which rebuilds and re-signs
the bundle.

Diagnose with three commands, in this order — the third is the one that actually
names the fault, the first two only tell you something is wrong:

    curl -s -m 3 -o /dev/null -w "%{http_code}\n" http://127.0.0.1:7391/   # 000 = nothing listening
    launchctl print gui/$(id -u)/claude-board | grep -E "^\tstate|last exit|runs ="
    ls -la "$(launchctl print gui/$(id -u)/claude-board | grep -A2 'arguments = {' | tail -1 | xargs)"

Read the program path out of `launchctl print` rather than assuming it — the plist is
rewritten on every install, and a stale path is the same failure with a different
cause. Every install check now asserts the real bundle, plist and secret survive
the check suite untouched (`test/install-harness.mjs`, `REAL_PATHS`), which is what closed the way this used to happen.

### A bare `kickstart` no longer picks up a source edit — only `./install.sh` does

`bin/daemon.mjs` used to run straight out of the clone, so a plain `launchctl kickstart -k
gui/$(id -u)/claude-board` was enough to pick up an edit. That stopped being true the
moment `install.sh` started staging a COPY of `bin/daemon.mjs` and all of `src/` into
`claude-board.app/Contents/Resources` and pointing the launcher at the copy (SECURITY.md
"the daemon's own code is now inside the signed bundle", ADR.md entry 15). A kickstart now
restarts the same already-built binary, which forks the same already-staged copy — an edit
to the clone underneath it changes nothing until `./install.sh` runs again, notices the
payload digest moved, rebuilds and re-signs the bundle.

The trap: the daemon still visibly restarts on a kickstart — same pid churn, same log
lines, same "daemon listening on 127.0.0.1:7391" — so nothing about the symptom says "you
are looking at old code." Compare behaviour against the file you just edited, not against
whether the process bounced. If you are iterating on `src/` or `bin/daemon.mjs`, the loop
is `./install.sh`, every time. (The degraded, no-launcher path is the one exception:
there, `bin/daemon.mjs` still runs straight out of the clone and a kickstart alone is
enough.) `test/check-install-payload.mjs` pins this directly: it edits a throwaway clone's
`src/server.mjs`, runs the ALREADY-BUILT launcher and asserts the old code is what answers,
then reinstalls and asserts the edit only takes effect after that.

### A carried-forward `ref_roots` record widens itself back to today's defaults on every install

`install.sh` checks a carried-forward `ref_roots` record against `DEFAULT_REF_ROOTS` on
every run and adds back whatever current default the record is missing (ADR.md entry 36),
printing the line naming what it widened. The trap: narrowing the allowlist with
`CLAUDE_BOARD_REF_ROOTS= ./install.sh` is **not a permanent choice**. It survives for any
directory the *current* defaults do not name, but the next plain upgrade re-adds every
directory that IS a current default regardless. A genuinely narrow list has to be
reasserted with the explicit env var on every run that might otherwise widen it.

### Where the clone lives silently sets the installer's health budget, and the checks pay it

`install.sh` waits for `/api/health` 20 times at 0.25s — unless the launcher was built by
this run *and* the clone sits under `~/Documents`, `~/Desktop` or `~/Downloads`, in which
case the budget becomes 480 tries. That is deliberate: a freshly built launcher has no TCC
grant yet, so reading `bin/daemon.mjs` out of a protected directory raises a dialog against
the launchd job, and two minutes is a person's budget to notice it and click Allow.

Nothing about that is visible from the check suite, and a clone in `~/Documents` is the
normal case. A health-gate check that points the installer at a port nothing will ever
bind could wait out the whole 480 tries — comfortably past `test/run.mjs`'s 180s
per-check ceiling, for a wait no human was ever going to answer.
`test/check-install-records.mjs`'s own health-gate check avoids exactly this with
`CLAUDE_BOARD_HEALTH_TRIES`, which overrides the resolved count (set to 4 there) after
both branches of the conditional, so neither real-world default moves. If a check that
shells out to `install.sh` is inexplicably slow, this is the first thing to measure —
and note it will NOT reproduce for anyone whose clone lives outside those three
directories.

### `lsregister` records are permanent, share a bundle id, and a dead one is a "damaged app" dialog on repeat

`install.sh` registers the bundle with LaunchServices so macOS will let it post a
notification at all. LaunchServices keeps every record forever, keyed by bundle id —
so any throwaway bundle a check builds under the same real bundle id (fakehomes,
`CLAUDE_BOARD_APP_DIR` overrides, fixtures built corrupt on purpose) leaves behind a
record indistinguishable from the real install's own. Notification Center resolves a
banner by bundle id and picks whichever record it likes, so the symptom is macOS
raising *"claude-board.app is damaged and can't be opened"* over and over while the
real install is fine and the board is up and serving.

The same dialog has a second, unrelated cause that needs no `lsregister` call at all —
see the next entry before assuming a stale record is what you are looking at.

`test/check-notify.mjs` cannot take the next entry's way out — `importFromFakeBundle` stages a real
`<name>.app` because `notifyBoundary` spawning the bundle executable is the behaviour
under test, and one of those is named `claude-board.app` exactly. So `install.sh` skips
registration for a bundle staged under a throwaway root (`is_throwaway_bundle_path`,
carried byte-identical in both scripts — `test/check-install.mjs` asserts they have not
drifted), and `uninstall.sh` withdraws the record *after* removing the bundle, so a
failed `rm` under `set -e` cannot leave the record gone and the bundle unable to ever
notify again. **A check that stages a bundle owes the same teardown**, visible only via
`lsregister -dump | grep -c 'claude-board.*\.app'` before and after the file runs.

Cleanup on macOS 26: `lsregister -kill -r` **no longer exists** (prints a removal
notice and exits 0, silently doing nothing — check `Date Initialized` in `-dump` to
confirm a rebuild happened instead). `lsregister -u <path>` does work, even on a path
that no longer exists, and takes many paths per invocation — `-dump` piped through
`xargs -n 200 lsregister -u` clears thousands of records in seconds. `-dump` prints
`/private/var/...` where `tmpdir()` says `/var/...`; check both spellings.

### A copied platform binary is SIGKILLed on exec from inside a `.app`, wherever the copy lives

Exec'ing a binary from inside a `.app` makes macOS evaluate that bundle, and an invalidly
signed binary is SIGKILLed on the spot. `/bin/sleep` and friends are platform binaries whose
signature is only valid on the SIP volume, so a *copy* of one is always invalid. The symptom is
the same *"claude-board.app is damaged and can't be opened"* dialog as a stale `lsregister`
record, but raised immediately by the exec rather than by Notification Center — and moving the
copy elsewhere does not help, because this is not Gatekeeper's path.

When a check needs a throwaway long-lived executable, `symlinkSync` a long path at
`process.execPath` rather than copying it: `ps` reports the path a process was started from, not
what the link resolves to, so the link proves what a copy would, and costs no disk where the copy
costs 115 MB a run.

### An unanswered Automation prompt hangs `osascript` for as long as it is unanswered, and killing it under the prompt records nothing

The first Apple Event an app sends to another app raises the *"X wants to control Y"*
dialog, and the sending process is **blocked inside that one event until somebody answers
it**. Measured while building ADR.md entry 93's tab surfacing (macOS 26, Chrome running,
Automation not yet granted): `osascript -e 'tell application "Google Chrome" to return
(count of windows)'` produced no output and no error for as long as it was left alone —
20 seconds, then 6 more on a second attempt. Not slow: stopped.

The half that decides the design is what happens if you give up on it. Killing the
blocked `osascript` records **nothing** — not an allow, not a denial — so the next attempt
starts the same dialog from scratch. There is no other way to obtain the grant either:
System Settings > Privacy & Security > Automation lists only pairs macOS has already
recorded an answer for, and `tccutil` cannot add one. A timeout shorter than a person
reaching for the mouse is therefore not the conservative choice, it is the choice where the
grant can never be obtained at all, every click pays the timeout forever, and the feature
silently never works. That is the whole reason `SURFACE_BUDGET_MS` in `bin/launcher.c` is
20 seconds rather than the two or three a script would normally get; trimming it "because
nothing should take that long" reopens exactly this.

A *recorded* denial behaves completely differently, and it is what the code's fast paths
are for: "Don't Allow" is remembered, and every later event to that app comes back
immediately with `Not authorized to send Apple events to <app>. (-1743)` on stderr. So
"blocked for 20 seconds" means a dialog is on screen, never that permission is missing.

Two consequences for anything else that reaches for `osascript` here:

- **Bound it, and end the errand on a timeout rather than moving to the next target.** A
  second `tell` to a different app while the first dialog is unanswered stacks a second
  dialog on it and costs another full budget, which is how one click turns into a minute.
- **Debugging this from an agent's shell prompts against the wrong app.** The dialog names
  the *responsible* process, which for a hand-run `osascript` is the terminal or the agent
  that spawned it, not `claude-board.app` — so probing by hand grants (or denies) a pair
  that has nothing to do with the product, and leaves a dialog on the reader's screen that
  they did not ask for. Bound every hand-run probe (`perl -e 'alarm 20; exec @ARGV' …`) and
  kill the `osascript` afterwards; `ps -Ao pid=,comm= | grep -w osascript` is the sweep.

### `XPC_SERVICE_NAME` does not tell you a process was started by launchd

The common lore — check `getenv("XPC_SERVICE_NAME")` against the job's `Label` to tell a
LaunchAgent start apart from a Terminal or Finder one — does not hold on this machine.
Measured on macOS 26 both ways: an interactive zsh in Terminal.app and a throwaway
LaunchAgent bootstrapped with `launchctl bootstrap gui/$UID` and a plist naming a real
`Label`, dumping `env` from inside the job. Both show `XPC_SERVICE_NAME=0` and
`XPC_FLAGS=0x0`. The variable is apparently only populated to the job's label for
services with a `MachServices` stanza a process connects to over XPC — an ordinary
LaunchAgent plist like this repo's, with no `MachServices` key, gets the same `"0"`
either way. Do not reach for it as a "was I started by launchd" signal without adding
`MachServices` and paying for the XPC machinery that comes with it.

What ADR.md entry 76 uses instead: an entry in the plist's own `EnvironmentVariables`
dict (`CLAUDE_BOARD_LAUNCHD_MARKER`), which launchd injects into the process it execs
because that dict is part of the job description launchd itself reads — and which a
stray LaunchServices launch of the same bundle can never carry, because that launch path
never consults `~/Library/LaunchAgents/claude-board.plist` at all. `getppid()` was
considered and rejected too: on this same machine a Finder double-click and a launchd
bootstrap both report launchd as the parent, since ordinary app launches also route
through launchd's own "generic launch" job spawning — so the parent pid does not
discriminate either.

---

## macOS notifications and sound

- [The board's banner works; macOS Focus is what hides it](#the-boards-banner-works-macos-focus-is-what-hides-it)
- [A top-level board field you add is served into the page, so `writeBoard` without `writePage` breaks the archive](#a-top-level-board-field-you-add-is-served-into-the-page-so-writeboard-without-writepage-breaks-the-archive)
- [Any check that boots a daemon will raise real banners unless the stranded grace is pushed out of reach](#any-check-that-boots-a-daemon-will-raise-real-banners-unless-the-stranded-grace-is-pushed-out-of-reach)
- [A bundle's notification identity belongs to `CFBundleExecutable`, and to nothing else in it](#a-bundles-notification-identity-belongs-to-cfbundleexecutable-and-to-nothing-else-in-it)
- [A freshly installed app bundle cannot post a notification until LaunchServices knows about it](#a-freshly-installed-app-bundle-cannot-post-a-notification-until-launchservices-knows-about-it)
- [`soundNamed:` searches `/System/Library/Sounds` and does NOT search the app bundle — the documented search path is backwards](#soundnamed-searches-systemlibrarysounds-and-does-not-search-the-app-bundle--the-documented-search-path-is-backwards)

### The board's banner works; macOS Focus is what hides it

`notifyRound` (`src/notify.mjs`) fires on the daemon's own stranded rule: a round left
awaited with no Watcher looking at its board, after the five-second grace (ADR.md
entries 55, 58, 97; CONTEXT.md "Stranded"). When a reviewer reports it "never fires", check the
OS before the code.

Focus config lives in `~/Library/DoNotDisturb/DB/`: `ModeConfigurations.json` for the
schedules, `ModeConfigurationsSecure.json` for the per-mode allow-list, and
`Assertions.json` for whether a mode is active *right now* (empty file = none active). A
mode in allow-list mode that does not list the notifying app routes every board banner
straight to Notification Center with no banner and no sound — indistinguishable from the
banner never having fired at all unless you go look.

One thing that will mislead you while chasing this: which app belongs on that allow-list
depends on which path fired. A daemon running from an installed bundle posts as
claude-board's own `CFBundleExecutable` and gets its own row in System Settings >
Notifications; a daemon running from the clone (no bundle) falls back to `osascript` and
posts as Script Editor instead (`src/notify.mjs`, `bin/notify.m` — see "A bundle's
notification identity belongs to `CFBundleExecutable`" below). Allow-listing one does
nothing for the other, and there is no longer a per-origin or per-browser-profile grant
to chase (ADR.md entry 58).

Verifying it end to end takes a board nobody is Attending: post a round to a board with no tab open
on it, or close the only tab watching one, then wait past the five-second grace. A board
a reviewer is actually looking at correctly raises nothing, so testing with the board in
front of you proves the wrong thing.

### A top-level board field you add is served into the page, so `writeBoard` without `writePage` breaks the archive

`renderBoardPage` spreads the whole board into `<script id="board-data">`, and
`test/check-http.mjs` pins that `pages/<id>.html` on disk equals a full render of the
stored JSON, and the served page is that render with the rounds off screen held, its
`#board-data` the same bytes (ADR 164) — which is what makes an archived board open from
Finder with no daemon. So a field written by anything that does NOT also re-render the
page silently breaks that invariant: the served markup grows a key the file on disk does
not have.

The stranded rule hit this (`strandedBanner`, written from a timer callback, where
re-rendering a multi-megabyte page board would be absurd). The fix is `stripDaemonOnly`
in `src/board.mjs` — a daemon-only field is removed from the client payload at both
places one is built (`renderBoardPage`, and `resolveBoardComments` for the SSE pushes).
Add a durable field the daemon writes outside a request and you want the same treatment,
or `writePage` beside every `writeBoard`.

The trap is that the suite will not tell you: `test/run.mjs` pushes the stranded grace out
of reach for every other check, so `npm run check` stays green and only
`node test/check-http.mjs` run alone with a live grace fails.

### Any check that boots a daemon will raise real banners unless the stranded grace is pushed out of reach

Since the stranded rule landed (`createStrandedWatch`, `src/stranded.mjs`), a board with an
open awaited round and nobody watching it is announced with a real `osascript` banner after
five seconds [was fifteen; narrowed 2026-08-11] — and "post an awaited round, then walk away"
is what almost every check that boots a daemon does. Measured, not assumed: `node
test/check-http.mjs` on its own, with a 200ms grace and a stub counting invocations, produced
**nine** banners.

`test/run.mjs` therefore sets `CLAUDE_BOARD_STRANDED_GRACE_MS` to a day for the whole suite,
so `npm run check` is silent. **A check run on its own does not get that**, so a single
`node test/check-<whatever>.mjs` that keeps a daemon alive past five seconds will put
banners on your screen. The checks that mean to exercise the rule
(`check-stranded.mjs`, `check-notify-round.mjs`, `check-notify-click.mjs`) set the variable
themselves and stand a fake `osascript` ahead of the real one on `PATH`; anything else that
grows a daemon and a long life wants the same two lines.

### A bundle's notification identity belongs to `CFBundleExecutable`, and to nothing else in it

`UNUserNotificationCenter` will not post from a binary that is not the bundle's own
`CFBundleExecutable` — not even one sitting inside `Contents/MacOS` of the same correctly
signed, correctly registered bundle. It fails at `requestAuthorizationWithOptions:` with
`Notifications are not allowed for this application`, no prompt, no row in System Settings,
nothing to indicate the problem is *which* binary rather than the bundle.

Measured on macOS 26.5 (ad-hoc signed bundle in `~/Applications`): the same compiled binary
posts fine as `Contents/MacOS/<CFBundleExecutable>` and is refused as
`Contents/MacOS/helper`, with only the filename changed between the two runs.

This is why the pomodoro notification is a `--notify` mode of `bin/launcher.c` rather than a
notifier binary next to it (ADR.md entry 19), and why "just add a small helper to the bundle"
is not available as a shape for anything else that needs to post. A second *bundle* works —
it has its own `CFBundleExecutable` — at the cost of a second everything else.

### A freshly installed app bundle cannot post a notification until LaunchServices knows about it

A bundle can be at `~/Applications/foo.app`, correctly signed, runnable, with a valid
`CFBundleIdentifier`, and still be refused with `Notifications are not allowed for this
application` — the identical error to the `CFBundleExecutable` trap above, from a completely
different cause. LaunchServices has not registered it yet. Its own scan of `~/Applications`
gets there eventually; "eventually" is not a thing the first pomodoro boundary after an
install can wait for.

```sh
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f ~/Applications/claude-board.app
```

`install.sh` runs exactly that, guarded by `[ -x ]` because the path is private, before it
asks for authorization. **Order matters:** register first, then request. A request that
reaches a not-yet-registered bundle does not queue, retry or prompt later — it leaves the
bundle recorded as *denied* (`authorizationStatus == 1`), which no amount of re-running
fixes, because macOS prompts once per bundle identifier and then answers from its own
record. The only way out is System Settings > Notifications > claude-board.

Debugging this at all needs `getNotificationSettingsWithCompletionHandler:`, since
`requestAuthorization` reports "denied by the user long ago" and "you are not a registered
app" with the same string. A throwaway bundle carrying the same `CFBundleIdentifier` as the
one under test reads the real status without disturbing it.

### macOS 26 refits and masks a legacy `.icns` itself, so the artwork's own padding and corners are invisible

Measured on macOS 26.5 (25F84) with a throwaway bundle whose icon is a **full bleed, opaque,
sharp cornered square**: `-[NSWorkspace iconForFile:]` returns it as a 412×412 body centred in
a 512 tile (0.80 of the canvas) with a squircle corner about 31 px in on the diagonal, plus the
system shadow. Identical numbers, to the pixel, for Bruno, Linear, Ghostty, Calculator, and for
this repo's icon before *and* after it was redrawn to the 0.80 grid. Fresh bundle identifiers
were used, so this is live compositing rather than an Icon Services cache.

Two consequences. Padding the artwork to four fifths and rounding its corners is a no-op on
this OS, since the system does both regardless, and a body already inset would be double-inset if it
refitted the *canvas*, which it does not; it refits the opaque bounds. And "the icon does not
fill its tile, the system drops it on a grey plate" is not reproducible here through this path:
a wrong-shaped legacy icns comes out of it looking correct. Keep the padded artwork anyway, it
is what older macOS and any non-IconServices consumer expect, but do not spend a rebuild on
icon geometry alone on macOS 26 without first measuring the surface that looks wrong.

The probe is four lines of AppKit (draw `iconForFile:` into an `NSBitmapImageRep`, scan for the
alpha bounding box, sample the corner) and is worth rewriting over trusting a screenshot: the
Finder, System Settings and Quick Look surfaces all read this same composited image. `qlmanage
-t` is not a substitute: it hung past two minutes on a bundle with no code signature.

### `rsvg-convert` refuses an XML comment containing `--`, silently taking down every size in the loop

Regenerating `bin/claude-board.icns` (comment above `LAUNCHER_ICON_SRC` in `install.sh`) runs
`rsvg-convert -w N -h N mark-grid.svg -o icon_NxN.png` once per size. An SVG comment that
contains a literal `--` (a plain-English aside, an em-dash rendered as two hyphens, "cost
the -- extra" style prose) makes libxml refuse the whole document with `XML parse error:
... Double hyphen within comment`, and every invocation in the loop fails the same way —
`rsvg-convert`'s own error mentions the file, not the comment, so the first instinct is to
suspect the geometry rather than the prose sitting above it. This is standard XML (`--`
is disallowed inside a comment body by spec); most browsers and other SVG tools tolerate
it anyway, which is why a comment written and eyeballed in a browser can still trip this
tool later. Write comments in `.svg` sources the same way you would inside a genuine XML
document — no `--`, spell it out or use a single `-` — since this is the one file type
here that is generated through a strict parser rather than displayed by a lenient one.

### `soundNamed:` searches `/System/Library/Sounds` and does NOT search the app bundle — the documented search path is backwards

Apple documents the opposite. Measured on macOS 26.5 (25F84): a bare name resolves
against `/System/Library/Sounds`, a file existing only in the posting bundle does not
resolve at all, and on a collision the stock sound beats a `~/Library/Sounds` copy. So
staging sounds into the bundle does not work, and a reader-supplied sound is reachable
only under a name no stock sound uses. The extension is optional; an unresolvable name is
**silence**, not a default. Encoded in `src/cues.mjs`'s `SOUNDS_DIRS` order, so the
preview resolves to the same file the notification plays.

---

## The menu bar status item

### A status item is not your window, and every obvious detector lies about it

`NSStatusItem`'s button window is composited by **ControlCenter**, not by the process that
created it. Measured while verifying ADR 72, every one of these is a false negative or a
false positive:

- `CGWindowListCopyWindowInfo` filtered to your own pid returns nothing in **every**
  condition, including for a plain `NSApplicationActivationPolicyRegular` app. A detector
  built on own-pid windows reports failure always, and has told you nothing.
- `button.window.windowNumber` is `4294967296` (2^32), not a real window-server number.
- `button.window.isVisible` is `1` even with `statusItem.visible = NO` and the window parked
  off-screen at `(0,-17 61x22)`. Worthless as a signal.
- The frame is height-zero for the first 1-2 seconds, so a synchronous check straight after
  `statusItemWithLength:` says "not in the menu bar" about an item that is working. Sample at
  t ≥ 2s.

The one detector that survived its own must-fail control: take `button.window.frame`, flip it
to CoreGraphics top-left (`screenHeight - (y + h)`), and search the **global** on-screen
window list for a layer-25 window at those bounds. It needs no Screen Recording grant — only
`kCGWindowName` is redacted without one. Two instances at once land in distinct adjacent slots,
which is how you know the geometry is a real allocation rather than computed hope.

### `LSBackgroundOnly` does not block a status item, and the activation policy is not why

A forked-and-exec'd child of the bundle executable shows a visible status item under
`LSBackgroundOnly=true` with no `LSUIElement`, from a shell and from launchd alike — and it
does so **with the `setActivationPolicy:` call omitted entirely**, policy left at `Prohibited`.
Keep the call to match `bin/notify.m`, but do not build a design on the belief that it is what
makes the item appear. Also: `-[NSApp setActivationPolicy:]` returns `NO` when the policy
already matches, because the BOOL means "did it change", not "did it succeed". Do not
error-check on it.

### Becoming an `NSApplication` inside a bundle registers that bundle with LaunchServices

Measured while landing `bin/menubar.m`: `+[NSApplication sharedApplication]` (plus
`setActivationPolicy:` / `finishLaunching`) from a process inside a `.app` adds an
`lsregister` record for that bundle **on the spot** — no window, no status item, no
daemon, nothing on screen. Withdraw with `lsregister -u`, re-run, and it comes straight
back.

That is correct and wanted for the real install, which `install.sh` registers deliberately
anyway. It is a slow disaster for a THROWAWAY bundle, and the check suite stages and runs
those: records are permanent, share the one bundle id, and a stale one naming a deleted
path is the "damaged and can't be opened" dialog (see "`lsregister` records are permanent"
above — 6908 of them once). `install.sh`'s `is_throwaway_bundle_path` guard does not help,
because macOS is doing the registering, not the installer.

Two things keep it closed, and they cover different cases:

- `bin/menubar.m` does not become an application until the daemon has answered once
  (`cb_ensure_item`), so a bundle whose daemon never answers registers nothing. That is
  what `test/check-install.mjs` relies on: it runs the launcher against an already-bound
  port, so the daemon exits and the item child never reaches AppKit at all. Structural —
  moving those three AppKit calls back to the top of `cb_menubar` re-opens it silently.
- `test/check-install-payload.mjs` boots a *working* install from a temp root, so its item
  really does appear and really does register. It withdraws the record itself, after its
  own `rm` and **in both spellings**: LaunchServices stores `/private/var/…` where
  `tmpdir()` says `/var/…`, and `lsregister -u` given only the second one silently does
  nothing (measured — the record survived).

`uninstall.sh` skips the withdrawal for a throwaway root, and its stated reason ("install.sh
skips REGISTERING one there") is now only half the story: it is true of the installer and
not of macOS. It is still correct in practice only because of the first bullet.

### Auto Layout resolves off-window, but `.frame` and the constraint it satisfies can disagree by a few points

Confirmed while landing the popover's `--menubar --probe layout` seam (criterion 13):
a detached view never added to any window still resolves a full constraint graph. The
idiom is `NSSize fit = view.fittingSize; view.frame = (NSRect){.size = fit};
[view layoutSubtreeIfNeeded];` — ask for the fitting size first (a plain `NSView`
left at its constructor's placeholder frame never receives a sizing pass on its own,
since nothing without a superview writes one back for it), write it back, then force
layout. No `NSApplication`, no window, nothing on screen; QUIRKS.md's own entry above
("Becoming an `NSApplication`…") already says forcing layout is fine, this is the exact
shape that does it.

The trap: a leading/trailing constraint pins a view's ALIGNMENT RECT, not its `.frame` —
identical for an `NSStackView` or an `NSBox`, but measured a consistent ~2pt OUTWARD
offset on each side for a plain borderless `NSTextField` (`+[NSTextField
labelWithString:]`): its alignment rect sits INSIDE its `.frame` by that much, so the
`.frame` itself is the wider, outer rectangle. A label pinned to the exact same anchors
as its sibling rows therefore reads a few points WIDER, and starting further LEFT, than
`.frame` alone would suggest for a matching `NSStackView`/`NSBox` row — measured exactly:
`x=12 w=240` for the label against `x=14 w=236` for its siblings, in a panel where both
are correctly pinned to the same content edges. It is not a bug in the pinning — the
constraint is satisfied exactly — only in reading `.frame` as if it were the alignment
rect. A check built on resolved frames should either read `-alignmentRectForFrame:` for
anything built from `NSTextField`/`NSButton`-family controls, or — simpler, and what
`test/check-menubar-client.mjs` does — tolerate a few points of slack in any
cross-control-type "these two edges must match" assertion. Keep the tolerance well
under whatever the fault under test actually moves things by (measured here: the real
layout fault this seam exists to catch moved rows by TENS of points, so a 3pt tolerance
loses none of the check's power).

### A main-queue `dispatch_after` never fires while a status item menu is tracking

Menu tracking runs the loop in `NSEventTrackingRunLoopMode`, which a plain main-queue block
does not reach — a watchdog scheduled that way hangs past any timeout you gave it. Any timer
in the menu bar process must be scheduled in the tracking mode too, or live off the main
thread. This is the trap waiting for the once-a-second countdown tick.

### Activating an accessory app for a popover: every obvious call is deprecated or too new

A status item's `NSPopover` cannot become key — so it cannot be driven from the keyboard at
all — unless the app is active. The two calls that come to hand both fail this repo's
warning-free build check (`test/check-launcher-env.mjs` asserts empty compiler stderr):
`-[NSApplication activateIgnoringOtherApps:]` is `API_DEPRECATED(macos(10.0, 14.0))`, and its
named replacement `-[NSApplication activate]` does not exist before macOS 14, so an unguarded
call to it will not build on an older SDK.

What compiles clean on both: `[[NSRunningApplication currentApplication]
activateWithOptions:NSApplicationActivateAllWindows]`. Only the *option*
`NSApplicationActivateIgnoringOtherApps` was deprecated in 14; the method was not.

### The once-a-second tick really does survive a popover being open

Measured while landing ticket 05, as the positive control for the trap above: with the tick
registered in `NSRunLoopCommonModes` and the popover shown, the countdown kept advancing
(`Work · 24:57` → `24:56` with `popover.shown == 1`), and an action dispatched onto the poll
queue from a button landed and repainted the popover's own line inside one second. The
registration is what buys that; a default-mode timer would have frozen there.

### `screencapture` is unavailable from an agent process tree

"could not create image from rect", sandboxed or not, for want of a Screen Recording grant.
Visual verification of anything on screen has to go through the window-list geometry above.

### A run loop with no input source does not wait — `runMode:beforeDate:` returns instantly

`-[NSRunLoop runMode:beforeDate:]` returns `NO` **immediately** when the loop has no input
source or timer attached, whatever date you hand it. The obvious long-lived idiom —
`while (!stop_requested) [[NSRunLoop currentRunLoop] runMode:… beforeDate:now+0.25]` — is
therefore not a quarter-second wait but a spin that burns a core until the signal arrives,
and nothing on screen or in the logs says so. `bin/notify.m`'s `flush_run_loop` has the same
shape and gets away with it because it runs for 0.25s total; `bin/menubar.m` lives for a
login session and cannot.

The fix is one line — `[[NSRunLoop currentRunLoop] addPort:[NSPort port]
forMode:NSDefaultRunLoopMode]`, a Mach port nothing ever sends to — and it is worth keeping
even once the status item installs sources of its own, so the loop's correctness does not
depend on which AppKit object happens to be alive. Measured after: 0.0% CPU, `0:00.00` of
CPU time across three seconds.

Pace the loop with `beforeDate:` rather than with whatever the source is, too: a timer-paced
loop notices a stop only when the timer next fires, which couples "how fast does this shut
down" to a number chosen for something else entirely.

### `NSURLSession` makes more than one raw TCP connection per logical attempt against a peer that resets instantly

Measured while landing ticket 03's reconnect-with-backoff: pointed a plain
`net.createServer` stand-in at the stream client, destroying every socket the instant it
accepted one (no HTTP response at all), and counted **three** separate `connection` events
per single call to `cb_stream_start` — not one. The three always land within a couple of
milliseconds of each other, and the gap to the NEXT group matches the backoff schedule
exactly (measured: groups at +270ms, +1339ms, +3467ms — the ~1s and ~2s doublings this
file's own code produces). So the multiplier is the platform's own low-level connection
handling underneath a single `NSURLSessionTask`, not a bug in the retry loop above it.

A check asserting an exact attempt COUNT against a raw connection log will therefore see
3x whatever the application-level retry count actually is, and a tight upper bound written
against "one attempt per retry" fails against correct code. Fold attempts closer together
than ~200ms into one cluster (cluster START timestamps, not the raw list) before asserting
anything about a backoff schedule's own timing — see the cluster-based check in
`test/check-menubar-client.mjs` ("a stream that cannot connect backs off").

---

## Shell, C and the filesystem

- [An apostrophe inside `${VAR:-...}` swallows the rest of a bash script](#an-apostrophe-inside-var--swallows-the-rest-of-a-bash-script)
- [Sizing a C array from `sizeof(arr)/sizeof(arr[0])` held in `static const int` is a VLA](#sizing-a-c-array-from-sizeofarrsizeofarr0-held-in-static-const-int-is-a-vla)
- [`DYLD_INSERT_LIBRARIES` (and friends) act on the process being loaded, not on what that process execs](#dyld_insert_libraries-and-friends-act-on-the-process-being-loaded-not-on-what-that-process-execs)
- [Two open flags macOS will not accept together](#two-open-flags-macos-will-not-accept-together)
- [A temp dir's spelling is not its realpath, and path confinement compares realpaths](#a-temp-dirs-spelling-is-not-its-realpath-and-path-confinement-compares-realpaths)
- [Two processes racing the same timeout: the daemon loses by its own poll interval](#two-processes-racing-the-same-timeout-the-daemon-loses-by-its-own-poll-interval)
- [Codex hands a stdio MCP server an allowlist of the environment, not the environment](#codex-hands-a-stdio-mcp-server-an-allowlist-of-the-environment-not-the-environment)
- [zsh does not split a command held in a variable](#zsh-does-not-split-a-command-held-in-a-variable)
- [A stub that logs under `umask 777` cannot reopen its log](#a-stub-that-logs-under-umask-777-cannot-reopen-its-log)

### zsh does not split a command held in a variable

`cmd="node bin/away.mjs status"; $cmd` runs a file of that whole name in zsh, where sh splits it.
Use an array or write the command out.

### A stub that logs under `umask 777` cannot reopen its log

The first append creates the file with mode 000 and the second is refused, which reads as a stub
called once. Create the log before lowering the umask, as `test/check-away.mjs` does.

### An apostrophe inside `${VAR:-...}` swallows the rest of a bash script

`echo "roots: ${REF_ROOTS:-(none — inside a board's project directory only)}"` is a
syntax accident, not a string: inside `${par:-word}` bash treats `'` as a quote character
even though the whole expansion is already inside double quotes. Everything up to the
next apostrophe — comments included, across any number of lines — becomes part of that
string. The symptom in `install.sh` was a chunk of comment block printed to stdout and
`xml_escape: command not found` forty lines later, neither of which points anywhere near
the real line. `bash -n` does **not** catch it (the file still parses). Write the branch
out with a plain `if` instead of reaching for a `:-` default.

### Sizing a C array from `sizeof(arr)/sizeof(arr[0])` held in `static const int` is a VLA

`bin/launcher.c` builds the child's `envp` from two tables, and the natural way to size it is
`char *envp[OVERRIDE_ENV_N + PASSTHROUGH_N + 1]` where `OVERRIDE_ENV_N` is
`(int)(sizeof(OVERRIDE_ENV) / sizeof(OVERRIDE_ENV[0]))`. If that division lives in a
`static const int`, clang accepts it but warns: `variable length array folded to constant
array as an extension [-Wgnu-folding-constant]`. A `const int` is not a compile-time constant
expression to a strict C compiler even when its initializer plainly is one, so using it to
size an array makes that array a VLA — silently accepted as a GNU/Clang extension, but a
warning `install.sh`'s `-Wall` build would carry forever. Fix: an
`enum { OVERRIDE_ENV_N = (int)(sizeof(...)/sizeof(...[0])) };` — an enum constant IS a real
compile-time constant, same value, zero warning. Only matters when the count sizes something;
a plain loop bound never triggers it.

### `DYLD_INSERT_LIBRARIES` (and friends) act on the process being loaded, not on what that process execs

Testing that `bin/launcher.c`'s execve-built environment drops `DYLD_INSERT_LIBRARIES`
before handing it to node, the obvious move is to spawn the compiled launcher with
`DYLD_INSERT_LIBRARIES=/tmp/does-not-exist.dylib` in its OWN environment. That crashes the
launcher itself, before a single line of `main()` runs:

    dyld[...]: terminating because inserted dylib '/tmp/does-not-exist.dylib' could not be
    loaded: tried: ... (no such file) ...

`DYLD_*` variables are read by `dyld` while loading whatever process they are set on. For
the test: point `DYLD_INSERT_LIBRARIES` at a dylib that exists and is harmless to load
(`/usr/lib/libgmalloc.dylib`) so dyld succeeds and the test is about `launcher.c`'s
filtering, not about dyld's refusal of a bad path.

The same fact is a gap in the real deployment: an attacker plist setting
`DYLD_INSERT_LIBRARIES` on the launcher itself would be honoured by dyld before `main()`
could build the filtered `envp`. Closing that means hardened-runtime signing, with its own
TCC consequences. The fix here is scoped to what the launcher hands node, not to what
launchd hands the launcher.

### Two open flags macOS will not accept together

`src/resolve.mjs` opens every reference with `O_NOFOLLOW_ANY` — Apple's "refuse if ANY
component is a symlink", `0x20000000` in `<sys/fcntl.h>`, which Node does not export.

- **`O_NOFOLLOW | O_NOFOLLOW_ANY` is `EINVAL`**, on every path including an ordinary
  regular file. They are alternatives, not belt and braces; passing both fails every
  open with an errno that says nothing about symlinks.
- Because the number is hardcoded, a check has to prove it still *does* something —
  `test/check-pure.mjs` swaps a directory component for a symlink between the check and
  the read and asserts the open is refused. Without that, a wrong or retired constant
  degrades silently into no protection at all.

`O_NONBLOCK` belongs in the same flag set for a different reason: `open` on a fifo with
no writer blocks forever, so without it the fifo guard never gets to run.

**A strong outer guard hides a weak inner one from your checks.** Both symlink-swap
checks were written first, and both are refused by `O_NOFOLLOW_ANY` at `openSync` — so
reverting `readFileSync(fd)` to `readFileSync(abs)`, and `fstatSync(fd)` to
`statSync(abs)`, left the whole suite green. The flag was masking the descriptor
entirely. Two guards that stop the same demo can defend quite different attacks (the
flag stops a symlink; only the descriptor stops `rename()`ing a plain regular file over
the name), and a check built on the demo pins whichever one runs first. If two mechanisms
are meant to be independent, each needs an attack the other cannot stop: here, a swap to
a regular file for the read, and a swap to a directory or an oversized file for the
guards.

### A temp dir's spelling is not its realpath, and path confinement compares realpaths

`mkdtempSync(path.join(tmpdir(), …))` hands back `/var/folders/…` on macOS, but `/var`
is a symlink to `/private/var`, so the same directory has two absolute spellings and
only one of them survives `realpathSync`. Anything in `src/resolve.mjs` that decides
containment compares canonical paths, so a check that builds a fixture root out of
`tmpdir()` and passes the *returned* path as an allowlisted root confines against
`/private/var/…` while the reference it then resolves is spelled `/var/…` — a
legitimate path refused, for a reason that has nothing to do with the code under test.
`realpathSync` the fixture root (and the file, when asserting the resolved path) before
using either in an assertion. The same trap is live outside the checks: a home
directory on an external volume is symlinked the same way, which is why the "does this
absolute path even name a place inside a root" test in `resolvePath` is decided on the
parent directory's realpath rather than on the path's spelling.

And realpath is not enough on its own for `$HOME`. It does **not** correct case on a
case-insensitive volume (`/users/you` canonicalises to itself), and APFS firmlinks give
`/System/Volumes/Data/Users/you` as a second, equally canonical path to the same
directory — so `realpathSync(a) === realpathSync(b)` is false for two names of one
directory, routinely, on a stock Mac. `src/resolve.mjs` compares `dev`+`ino` instead
(`isHomeOrAbove`), and keeps the string test only as a fast path. If you are writing any
"is this the same directory" test on this OS, assume the string answer is wrong.

### Two processes racing the same timeout: the daemon loses by its own poll interval

The shim and the daemon both read `CLAUDE_BOARD_TIMEOUT_MS` and default to the same 50
minutes, and only the daemon's side of that race does anything: its timeout branch is
what broadcasts `awaitExpired`, closes the lapsed round and returns the timeout packet.
The shim used to win that race by default twice over: its deadline started at
`blockingWait` entry while the daemon's started after connect and parse, and
`waitForRound` (`src/server.mjs`) polls the store every 120ms, so the daemon can only
notice its own deadline at the next tick after it. Since ADR 145 both wait to the round's
stored deadline, so the first half is gone and the poll interval is the whole race. A margin sized for request latency is therefore not
enough: `WAIT_GRACE_MS` (`bin/mcp.mjs`) is floored at 250ms for the poll interval, not
for the network. If you shorten the poll interval or add a second waiter, that floor is
the thing to re-check — and the symptom of getting it wrong is silent, since both sides
report `status: 'timeout'` either way. The check that catches it runs a daemon and a
shim on one shared cap and asserts the ROUND was closed on disk.

---

### Codex hands a stdio MCP server an allowlist of the environment, not the environment

Claude Code and OpenCode spawn a stdio MCP server with the whole parent environment plus
the registration's own variables, so a `CLAUDE_BOARD_*` knob exported in the shell that
started the session reaches `bin/mcp.mjs`. Codex does not: `codex-rs/rmcp-client` builds
the child's environment from a fixed allowlist (`HOME`, `PATH`, `USER`, `SHELL`, `TMPDIR`,
the locale and CA variables) plus the `[mcp_servers.<name>.env]` table, and forwards
nothing else. `CLAUDE_BOARD_HEADLESS=1 codex exec ...` therefore silences nothing, and a
`CLAUDE_BOARD_PORT` or `CLAUDE_BOARD_SECRET_FILE` in the shell is invisible to the shim
under Codex (the port record beside the secret still works, since `HOME` gets through).
This is why the interactivity declaration for Codex lives in the registration's `env`
table (`codex mcp add --env CLAUDE_BOARD_CLIENT=codex`, install.sh step 5) and nowhere
else, and why the unattended-run rule for Codex is `-c mcp_servers.claude-board.enabled=false`
rather than an environment variable. `codex mcp add` has `--env` only; the `env_vars`
forwarding list is config.toml-only.

## Worktrees, the shared checkout, and two files with the same tail

- [The same absolute-looking path can name two different checkouts](#the-same-absolute-looking-path-can-name-two-different-checkouts)
- [Scratch probe scripts belong in the worktree, not `/tmp`](#scratch-probe-scripts-belong-in-the-worktree-not-tmp)
- [Git in a worktree agent runs only when piped](#git-in-a-worktree-agent-runs-only-when-piped)
- [A `cd <shared> && python3` write is not guarded](#a-cd-shared--python3-write-is-not-guarded)
- [A heredoc or inline script followed by a run is refused](#a-heredoc-or-inline-script-followed-by-a-run-is-refused)

### The same absolute-looking path can name two different checkouts

A worktree agent's own tracked files live under `.claude/worktrees/<name>/...`, but
this repo's `SPEC_*.md`/`TICKETS_*.md` are gitignored and only exist in the SHARED
checkout (`<shared checkout>/SPEC_*.md`, e.g. `~/Documents/claude-board/SPEC_*.md`),
read/edited there on purpose. That trains a reasonable habit — "this repo's absolute
path is `<shared checkout>/...`" — that is wrong for every TRACKED file:
the shared checkout and a worktree are two separate git checkouts, so the same
filename under each root is two different files, and nothing about `Read`ing the
former warns you it isn't the one your `Bash` commands (which default to the
worktree's cwd) are operating on.

It presents as a stale-looking read that is not a cache bug: the shared checkout's
copy of a tracked file can sit behind whatever commit it last had checked out
(a merge the worktree branch picked up was never applied to the shared checkout's
own working tree), indistinguishable from staleness until you check which checkout
the path you typed actually resolves to.

Once a task hands you a shared-checkout path for the gitignored spec/tickets files,
do not let that path's PREFIX leak into where you read or edit anything else —
every tracked file's path starts with the worktree's own root, spelled out in full.
If a `Read` result ever looks implausibly behind what `git log`/`grep` say the
branch contains, check which checkout the path resolves to before doubting the tool.

### A worktree can already hold ANOTHER ticket's uncommitted work, so a red suite is not necessarily yours

Two slices of one spec handed out at the same time can land in the SAME worktree
directory — the second brief says "your own worktree" and means it, but the path it
resolves to is one another agent is already editing. Nothing announces this: `git status`
is the only tell, and it reads like your own mess until you notice the modified files have
nothing to do with your ticket.

Measured: `npm run check` on ticket 01's finished work came back with four red files, three
of them (`check-launcher-env`, `check-notify-click`, `check-install`) failing on
`Undefined symbols: _cb_menubar` — ticket 03's half-wired `bin/menubar.m`, uncommitted in
the shared tree. Every minute spent reading those is spent on someone else's in-flight
edit.

What settles it in one step, and is worth doing before touching anything on a suite you
did not expect to be red: `git worktree add --detach <path> <branch>`, apply ONLY your own
files' diff there (`git diff -- <your files> > p && git apply p`), and run the suite in
that. It answers "is this mine" and "is the branch itself red" at once. Then
`git worktree remove --force` it. The same tree-sharing also means `git commit -a` sweeps
up the other agent's work: name your files explicitly on `git add`, every time.

### Git in a worktree agent runs only when piped

Inside an isolation worktree the Bash hook refuses a bare `git status`, `git diff`,
`git log`, `git add` and `git commit` ("runs rtk with a git command among its operands",
or "must target its own worktree"): rtk rewrites the command into an `rtk`-wrapped form the
isolation check cannot resolve. rtk leaves an already-piped command alone, so the same
command with `2>&1 | tail -20` on the end runs, and so does `/usr/bin/git ...` (rtk does not
rewrite an absolute launcher). `git merge` and `git rev-parse` need nothing; an `&&` chain,
`git -C <worktree>`, `env git` and `rtk proxy git` are all refused. Two owners lost about six calls each to it
(2026-09-03) before finding the pipe.

### A `cd <shared> && python3` write is not guarded

The guard that refuses `cd <shared checkout> && git ...` and the `Edit` tool's refusal of a
shared-checkout path do not cover a plain Bash write: `cd <shared> && python3 - <<'EOF'`
edits the shared checkout's tracked file and the worktree's `git status` stays clean, so
nothing tells you. One owner did it six times to `src/ui.mjs` before noticing (2026-09-03)
and had to reverse each edit by hand. Never `cd` out of the worktree for an edit; the
entry above says why the path looks right and is not.

### Scratch probe scripts belong in the worktree, not `/tmp`

A worktree-isolated session refuses shell commands it cannot statically prove
stay inside the worktree, and a heredoc redirect (`cat > /tmp/probe.mjs <<'EOF'`)
is one of them — it is rejected before it runs, however harmless. Write throwaway
probe scripts to the worktree root with the `Write` tool and delete them before
committing; `node probe.mjs` from the worktree cwd then resolves `./src/*.mjs`
relatively, which is also the one import path that cannot accidentally reach the
SHARED checkout's copy of a tracked file (see above).

### A heredoc or inline script followed by a run is refused

A worktree agent's hook refuses one command that writes or edits through a heredoc and then
runs node: `cat > .x.mjs <<'EOF' ... EOF` then `node .x.mjs` (2026-10-12), and a
`python3 - <<'EOF'` edit of a tracked file then `node .x.mjs` (2026-10-19), both "too
complex to verify that it stays inside the worktree". A multi-statement `node -e "..."` that
dynamically imports from `./src` is refused the same way. The heredoc edit alone runs, and so
does the script alone: write a probe with the Write tool, make an edit in its own command (or
with the Edit tool), and run each as one plain command.

---

## Vendoring a CJS-shaped npm package under `"type": "module"`

- [`prismjs` has no ESM build, and its component files assume a shared global, not a module system](#prismjs-has-no-esm-build-and-its-component-files-assume-a-shared-global-not-a-module-system)
- [`mermaid.min.js` is a classic-script IIFE, not CJS and not ESM -- neither `import()` nor `createRequire` loads it](#mermaidminjs-is-a-classic-script-iife-not-cjs-and-not-esm----neither-import-nor-createrequire-loads-it)
- [`marked`'s own emphasis/strikethrough tokenizer is quadratic on unclosed delimiter runs](#markeds-own-emphasisstrikethrough-tokenizer-is-quadratic-on-unclosed-delimiter-runs----the-exact-class-of-bug-adr-62s-ceiling-asked-to-close)
- [No `timeout`/`gtimeout` on a bare macOS box](#no-timeoutgtimeout-on-a-bare-macos-box----use-perl--e-alarm-n-exec-argv-cmd-to-bound-a-hanging-command)

### `prismjs` has no ESM build, and its component files assume a shared global, not a module system

`prismjs` ships no ESM build: `components/prism-core.js` is a UMD script that assigns
`module.exports` and `global.Prism`, and every one of the 22 grammar files this repo needs
references a bare, UNDECLARED `Prism`. The ecosystem assumes either a `<script>` tag or
sequential CJS `require()`, both of which supply that identifier as a shared global.

It presents as a silent no-op followed by a `ReferenceError`. Under this repo's root
`"type": "module"`, importing `prism-core.js` unmodified as a `.js` file parses it as
an ES module: nothing throws, but nothing is exported either, and every grammar file that
follows fails with `ReferenceError: Prism is not defined` — ESM is always strict mode, so it
never falls back to an implicit global the way a sloppy-mode `<script>` or CJS wrapper does.

Give every vendored prismjs file a `.cjs` extension instead of `.js`, and load them with
`createRequire(import.meta.url)` from an `.mjs` loader (`src/vendor/prism/index.mjs`). Node
decides a module's type from a `.cjs`/`.mjs` extension outright, ignoring the nearest
`package.json`'s `"type"`, so the files run as CommonJS regardless of the rest of the repo and
their global-sharing works as upstream intended — zero bytes of upstream changed, which is what
keeps the recorded digest meaningful. Require the grammars **in dependency order** (bases before
what extends them: `clike` before `javascript`, `markup` before `jsx`/`markdown`). A grammar
file existing on disk with the right sha256 is not evidence it loads, so
`test/check-vendor-digest.mjs` calls `Prism.tokenize` against a real sample per language.

Check a future vendor drop's own npm dist for an ESM build (as `marked` ships) before reaching
for `.cjs` + `createRequire`: it is the right tool only when upstream is genuinely CJS/UMD-shaped
and rewriting it byte-for-byte is off the table.

### `mermaid.min.js` is a classic-script IIFE, not CJS and not ESM -- neither `import()` nor `createRequire` loads it

A third shape, distinct from prismjs's CJS/UMD one above: mermaid's own `dist/mermaid.min.js`
build (the single self-contained one this repo vendors, `src/vendor/mermaid/`) is
`"use strict";var __esbuild_esm_mermaid_nm;(__esbuild_esm_mermaid_nm||={}).mermaid=(()=>{…})();
…globalThis["mermaid"]=globalThis.__esbuild_esm_mermaid_nm["mermaid"].default;` -- no
`module.exports`, no `require()`, no `import`/`export` anywhere. It is written for exactly one
loading mechanism: a `<script>` tag, where a top-level `var` becomes a property of the real
global object (classic-script scoping) so the assignment on the first line and the read on the
last line are the SAME binding.

It presents as `TypeError: Cannot read properties of undefined (reading 'mermaid')` on the very
last line, with no hint that the first line is where it actually went wrong. `import()`ing this
file (Node's loader, or a browser's, makes no difference) parses and runs it as an ES MODULE, and
an ES module's top-level `var` stays MODULE-scoped -- it never touches `globalThis` at all. So the
opening `(__esbuild_esm_mermaid_nm||={}).mermaid = …` sets a binding nothing else can ever see,
and the closing `globalThis.__esbuild_esm_mermaid_nm["mermaid"]` reads back `undefined` off the
real global, which was never touched. Reproduced directly: `import()`ing the file under plain Node
throws that exact TypeError; `createRequire` doesn't help either, since nothing in the file ever
calls `require()` or sets `module.exports` for CJS interop to find.

What loads it correctly: `vm.runInThisContext(source)` (`src/vendor/mermaid/index.mjs`) runs the
text with genuine top-level-SCRIPT scoping against the real global object -- the same semantics a
`<script>` tag has, without needing a browser to get them. `globalThis.mermaid` comes back a real
object with callable `.run`/`.initialize` afterward. This is also why src/ui.mjs's own runtime
loader never uses `import()` either, even pointed at the same-origin vendored copy instead of a
CDN URL: it would fail the identical way, plus a SEPARATE, independent way (a module fetch is
CORS-gated over `file:` regardless of same-origin-ness -- see "No external assets" above). A
dynamically inserted classic `<script src>` element is what src/ui.mjs uses instead, which needs
no vm-style trick at all in a real browser -- `vm.runInThisContext` is a Node-only stand-in for
proving under `test/check-vendor-digest.mjs` that the real vendored bytes actually execute, since
this repo's suite has no real browser to run them in for real (see "The DOM stand-in's ceilings"
above).

Check a future vendor drop's own npm dist for whether it still ships this shape at all: mermaid's
OWN `dist/mermaid.esm.min.mjs` entry is a genuine ES module (and was this repo's very first
choice) -- rejected here not for a loading-mechanism reason but a vendoring-cost one, since it
lazy-`import()`s 103 further chunk files (~3.49MB) that would all need vendoring too, against
`mermaid.min.js`'s single 3.4MB file with zero `import()` calls.

### `marked`'s own emphasis/strikethrough tokenizer is quadratic on unclosed delimiter runs -- the exact class of bug ADR 62's ceiling asked to close

`Tokenizer.emStrong` (matches `_.._`, `__.._`, `*.._`, `**.._`) and `Tokenizer.del`
(GFM `~~.._`) are both called once per character position by marked's inline scan
loop; on failure to find a closer, each rescans forward to the end of the remaining
string before giving up. That's O(n) work per failed position and O(n) failed
positions on content shaped like `' _a'.repeat(N)` (never closes) -- O(n^2) overall,
reproducing on board-content scale (an untrusted file, not a hand-typed one) the
exact DoS class this repo vendored a real parser to close in the first place.

The vendored bytes cannot be patched (ADR 62 pins them to a recorded sha256
`test/check-vendor-digest.mjs` asserts offline, deliberately, so the digest check
catches drift). The fix is a targeted `marked.use({tokenizer: {emStrong, del}})`
override with a linear replacement, memoizing "no closing run exists in the searched
suffix" per delimiter key -- since the scan loop only ever shrinks its remaining
string as it advances, one failed full-length scan proves every shorter (later)
suffix closer-less too, for free. `marked.use({tokenizer:{...}})` falls back to the
ORIGINAL (quadratic) method only when the override returns the literal value
`false`; returning `undefined` for "no match" is what keeps the slow path from ever
running.

The memo's correctness argument is scoped to ONE pass over ONE string, and nothing
about a module-level `Map` enforces that: a SUCCESSFUL match calls `Lexer.lexInline`
on the emphasis content, which fires the same hook, resets the memo and leaves its
own bounds in it. The outer scan then inherits a bound derived from an unrelated
string -- which both deletes emphasis silently (history-dependent within one
paragraph) and voids the linear-time bound itself, since every successful match
wipes what the failing ones learned. A homogeneous perf fixture (never matching)
can't catch this -- it never nests -- so the N2 fixtures need an INTERLEAVED shape
too. `src/markdown.mjs` saves and restores the memo around the nested lex
(`lexNested`); anything else that reaches back into marked's inline lexer from
inside a tokenizer override needs the same treatment.

### No `timeout`/`gtimeout` on a bare macOS box -- use `perl -e 'alarm N; exec @ARGV' <cmd>` to bound a hanging command

Diagnosing the quadratic-marked issue above needed a hard wall-clock cap on a
command that might genuinely hang forever (an adversarial input against an
unknown-complexity tokenizer). GNU `timeout` doesn't exist on stock macOS, and
`coreutils`' `gtimeout` isn't installed on this machine either. `perl` is
always present (system Perl ships with the OS) and `alarm(N); exec(@ARGV)`
sends SIGALRM to the exec'd process after N seconds, killing it if it hasn't
exited -- a one-liner that needs no install and works for any command, not
just ones with their own timeout flag. Background-and-poll (`run_in_background`
+ waiting) works too but costs a full round trip per attempt; `perl -e 'alarm
N; exec @ARGV' node ...` gets a bounded answer synchronously, which is what
bisecting "how many reps until this blows up" actually wants.

---

## Shapes the page-board stage is pinned to

- [The stage is a constant `100vh` box, not a box that grows to its content](#the-stage-is-a-constant-100vh-box-not-a-box-that-grows-to-its-content)
- [A stage's height has two floors as well as a cap](#a-stages-height-has-two-floors-as-well-as-a-cap)
- [The board's own mermaid engine is vendored, and that broke stage-rendered diagrams on purpose](#the-boards-own-mermaid-engine-is-vendored-and-that-broke-stage-rendered-diagrams-on-purpose)
- [What a `srcdoc` stage can actually load: siblings served, nothing over `file://`](#what-a-srcdoc-stage-can-actually-load-siblings-served-nothing-over-file)
- [A stage's first message can beat the parent's deferred listener -- fire-and-forget is wrong by construction](#a-stages-first-message-can-beat-the-parents-deferred-listener----fire-and-forget-is-wrong-by-construction)
- [Two traps from driving the browser checks, and one env var](#two-traps-from-driving-the-browser-checks-and-one-env-var)

Constraints that look arbitrary at the call site. Each was settled deliberately (the first
three without an `.agents/adr/` entry, the mermaid-delivery ones under ADR 108), and every
one breaks silently if changed.

### The stage is a constant `100vh` box, not a box that grows to its content

The rendered templates use `position: sticky` and their own full-viewport `<dialog>`, neither of
which survives a frame sized to its content. So a page board's stage is a constant `100vh` box
that scrolls internally. Sizing it to the document breaks the artifact's own chrome, not the board's.

### A stage's height has two floors as well as a cap

Every stage outside a page board fits its reported height (ADR 119, `applyStageHeight` in
src/ui.mjs). 320px is the placeholder and a soft floor: a stage goes under it only when two reports
in a row agree, because a stage that sizes itself from the viewport reports a collapsed sliver on
first paint and would lock its card there. 120px is the hard floor under that. The page board's own
stage is gated out by its round (`isPageStage`), never by `body.page-board`: that class follows the
round on screen, and an inline height on a page round's frame would beat its `100vh` on the flip back.

### The board's own mermaid engine is vendored, and that broke stage-rendered diagrams on purpose

Superseded: this used to read "the mermaid CDN fallback is pinned to the version the board CSP
names" -- three parties (the CSP's `script-src`/`font-src`, src/ui.mjs's own loader, and a
skill-side renderer's fallback) had to agree on one `mermaid@<version>` string, because a CSP
source expression ending in `/` is a prefix match and a drift between any two of them broke a
diagram on exactly one of the surfaces it should have rendered on.

The board's own mermaid rendering (a `kind: 'mermaid'` context block, `src/ui.mjs`) is vendored
now: a digest-pinned file under `src/vendor/mermaid/` (`test/fixtures/vendor-manifest.json`),
served as a third content-addressed sibling asset alongside `ui-<hash>.js`/`styles-<hash>.css`
(`src/assets.mjs`), loaded by a dynamically inserted classic `<script src>` -- never `import()`,
which both fails over `file:` (module fetches are CORS-gated regardless of same-origin-ness) and
fails outright against this particular upstream build (mermaid.min.js is a classic-script IIFE;
its top-level `var` only reaches `globalThis` under classic-script scoping, not module scoping --
see `src/vendor/mermaid/index.mjs`'s own header). No CSP clause names an external host for it any
more, so there is no version string left for anything else to drift against.

That is a SEPARATE code path from a stage's own self-generated mermaid diagram (`html` block
content, sandboxed with an opaque origin, so a same-origin vendored asset resolves to nothing
inside it) -- and vendoring BROKE that path, deliberately and with the cost accepted. Say it
plainly, because the shape of the breakage is easy to misread as a drift problem for later: it is
neither conditional nor future.

A stage is `sandbox="allow-scripts"` with no `allow-same-origin` (src/render.mjs), so it runs at an
opaque origin. `'self'` matches nothing at an opaque origin and a relative URL resolves to nothing,
so the vendored engine is unreachable from inside a stage by construction. The old
`script-src ... https://cdn.jsdelivr.net/npm/mermaid@11.16.1/` was a HOST source, and a host source
does match from an opaque origin -- which is why the skill-side renderer templates
(`~/.claude/skills/visualize`, `~/.claude/skills/explain`, outside this repo) load mermaid from that
URL and why it worked. `visualize/check.mjs` says so in its own words: "The pin is the whole reason
a diagram renders on a board instead of falling back to its raw source."

Dropping the host clause removed the only source a stage ever had. So every `/visualize` and
`/explain` artifact posted to a board now shows raw mermaid source where its diagrams used to be --
immediately, unconditionally, on the first board rendered after this landed. Not a version anchor
that might drift; the load is refused by the CSP.

The trade was made with that price named: closing the last external-host allowance is what the
whole vendoring exists to do, and re-admitting the host for the stage case would reopen exactly the
supply-chain hole it closed (a compromised publish at that path reads every answer on every board
rendered after it). The degradation is the honest one the renderer already implements -- raw source,
never a wiped diagram. If stage diagrams are ever wanted back, the only route that keeps the host
out of the CSP is inlining the engine into the stage's own `srcdoc`, which costs ~3.4 MB per such
stage inside the stored board document; that was weighed and declined.

Superseded in part (ADR 108, measured 2026-08-19): "`'self'` matches nothing at an opaque origin
and a relative URL resolves to nothing" is wrong for a `srcdoc` frame, and a third route existed --
see the next section. The supply-chain closure itself stands unchanged.

### What a `srcdoc` stage can actually load: siblings served, nothing over `file://`

Measured (Chrome stable and `--headless=new`, a static harness mirroring the exact page CSP and the
`sandbox="allow-scripts"` srcdoc shape), against the section above's reasoning:

- A `srcdoc` document inherits the parent's **base URL**, so a bare relative `src` resolves against
  the board page's own URL -- `/b/<sibling>` served, the sibling file over `file://`. It does not
  "resolve to nothing".
- It also inherits the parent's **CSP with `'self'` still bound to the parent's origin**. The
  frame's own origin being opaque changes neither binding: a bare sibling
  `<script src="mermaid-<hash>.js">` inside a stage is admitted by `script-src 'self'` and, served,
  it loads and runs. What refused it in production was never the CSP but the credential gate -- an
  opaque-origin fetch carries no `SameSite=Strict` cookie and answered 401, which is why
  `isOpenRoute` (src/server.mjs) carries its one asset exception for the mermaid name shape.
- Over `file://` the same tag can NEVER load, and no CSP spelling changes it: probed identical with
  the page CSP, with no CSP at all, and with `script-src file:`. Chrome's local-resource rule grants
  `file:` subresources only to file:-origin contexts, and a sandboxed frame is an opaque origin.
  (`allow-same-origin` cures it in the probe -- that is the proof it is the origin rule, not policy,
  and not a lever this repo pulls: the opaque origin is the stage's security model.)

So anything that wants bytes inside a stage on the Finder surface has exactly two routes: inline
them in the `srcdoc`, or let the parent do the work and message the result in. Mermaid delivery is
therefore hybrid (ADR 108): sibling tag for the served surface, and a `window.mermaid` facade in
the injected prelude that renders via the parent for archives. Test the two surfaces separately,
always -- a green served page says nothing about Finder, and the DOM stand-in can see neither.

### A stage's first message can beat the parent's deferred listener -- fire-and-forget is wrong by construction

The page's `message` listener registers when deferred `ui-<hash>.js` executes, after the whole
parent document parses. A srcdoc stage's own scripts run on the frame's schedule, not the
parent's, so a stage that posts on its first parse can post into a window with no listener --
the message is silently lost, nothing errors, and the symptom is "works most runs" (measured:
one archive render in two lost real-time headless, 100% lost with CDP instrumented, 100% fine
under `--virtual-time-budget` -- the skew between recipes IS the diagnostic that it is a race).
Two non-fixes, both measured or reasoned to death in the mermaid work: a parent ready-broadcast
can be missed too (at parent-parse time the iframe's `contentWindow` is still `about:blank`; the
srcdoc navigation replaces it, losing the ping), and registering a buffering listener inline in
the head costs bytes on every page, which AC-level byte-purity refuses. The shape that is
deterministic: the STAGE resends on a timer until answered (mermaid facade: 150ms x 80 ticks,
then the honest degrade), and the PARENT drops a `requestId` already in flight for that frame so
a duplicate is never drawn twice and never bounces off the batch ceiling into a refusal that
races the real reply. `stageAgentScript`'s own `ready` announce has the SAME exposure and is NOT
fixed -- a stage that announces before the parent listens gets no comment mode, no pins, no
chrome band; if that ever surfaces, the fix is this same resend, not a broadcast.

### Two traps from driving the browser checks, and one env var

- **CDP `Network.enable` misses a brand-new OOPIF's first bytes.** Attaching instrumentation to
  a freshly created sandboxed iframe's target races its first subresource fetch; the request you
  care most about (the stage's engine fetch) is exactly the one that got away. Assert network
  behaviour at the PROCESS level instead: launch Chrome with `--proxy-server` pointed at a local
  sink and read what actually tried to connect (`createWitnessProxy` in `test/browser-support.mjs`,
  the harness the browser checks share). Expect
  Chrome's own background chatter (accounts.google.com etc.) in the sink; filter by host, don't
  assert an empty log.
- **`CLAUDE_BOARD_PORT=0` silently becomes 7391**: `Number(...) || DEFAULT_PORT` in
  src/server.mjs treats the legitimate "give me an ephemeral port" zero as unset. Pick a real
  scratch port in harnesses; do not ask for 0.

---

## First bites

Traps that have bitten once. A second bite moves the entry up into the section it belongs to.

- **A link that wraps has no link at the centre of its box.** At 390px a track page's link to
  another work's step runs over two lines, and a press at its `getBoundingClientRect()` centre
  landed on the plain text beside it: nothing opened (2026-12-14). Press inside one of its
  `getClientRects()`, as `press` in `test/browser-check-missions.mjs` does with the first.
- **An invisible hit area is no part of the element's box.** A phone's PR chip and a linked track
  stop draw 20px and 24px and take 44px from an absolutely placed `::before`, which
  `getBoundingClientRect()` leaves out, so `phoneFaults` read 20px chips as too small. It reads
  the `::before`'s negative insets from `getComputedStyle(el, '::before')` (`test/browser-support.mjs`).

- **Every shim a check spawns is the same session.** `bin/mcp.mjs` names its session by its
  parent process (`process.ppid` and its start), and `spawnShim` makes the check itself that
  parent, so two shims in one check are one session to the daemon: same binding, same rounds.
  A check about two sessions spawns the shim under its own shell, `sh -c '"$node" mcp.mjs; exit
  $?'` (the trailing command keeps `sh` from exec-ing node in its place), and wraps the child in
  `McpClient`; the shell's pid is then the session (`test/check-mission-board.mjs`).

- **A comment on a markdown or question block is stored and never drawn.** The submit keeps any
  comment whose `blockId` names a real block, but only `mermaid` and `html` render a comment list
  (ADR 28), so a check fixture commenting on a markdown block passes every packet and store
  assertion while the page shows nothing. A check about a drawn comment targets a diagram or a stage
  (`test/check-images.mjs`).

- **`yarn check` runs none of the checks.** Under yarn 1 it is yarn's own integrity built-in, which
  beats the `check` script in `package.json`: "success Folder in sync.", exit 0, in 0.02 seconds.
  `node test/run.mjs` (or `yarn run check`) is the suite.

- **`check-mcp`'s `refusal must be immediate` is a 2000 ms wall-clock assert on a CI runner.** PR #10 (2026-11-06):
  Node 24 alone failed at 2192 ms, on a change that touches no MCP code, with Node 22 and 26 green. Rerun the job
  (`gh run rerun <id> --failed -R JerryLui/claude-board`) before reading it as a regression.

- **CI's macOS arm64 jobs can be cancelled with no runner ever assigned.** PR #9 (2026-11-04): all three
  `check` jobs read `cancelled` after 15 min with `runnerName` null; the annotation said "The job was not
  acquired by Runner of type hosted even after multiple attempts" and "Due to capacity constraints, jobs
  targeting macOS arm64 runners may experience longer queue times". Nothing ran, so it says nothing about
  the change: rerun (`gh run rerun <id> --failed`), and run `npm run check` locally meanwhile.

- **A SharedWorker that ends tells its tabs nothing.** Chrome 155 headless: `Target.closeTarget`
  on the stream worker fired no `error` on the tab's `SharedWorker` and no `close` on its port
  (`'onclose' in port` is false), and the tab went on posting into the dead port, deaf to every
  push. A tab learns its worker is gone only from an answer that stops coming (the `ack` in
  `src/stream-worker.mjs`); `new SharedWorker` with the same URL and name then starts a fresh one.
  One whose script fails to load (a 404) mostly says so: Chrome 155 fires a plain `error` Event at
  the `SharedWorker` a few ms on, and now and then loses it (2026-12-22), so a tab gives a fresh
  worker two seconds to answer and then opens a stream of its own.
- **Every `Target.createTarget` tab opens in the one headless window, the newest in front.** The
  others read `visibilityState` 'hidden' and `Target.activateTarget` brings one forward, which is
  how a check hides a tab and shows it again (`show` in `test/browser-check-answered-tabs.mjs`).
  `Page.setWebLifecycleState { state: 'frozen' }` on a hidden tab holds its own tasks, a port
  message included, until 'active', while `Runtime.evaluate` still answers in it.
- **The lingering osascript stub logs its spawn before it can hear SIGTERM.**
  `STUB_OSASCRIPT_LINGERING` (`test/support.mjs`) appends its `spawn` row, then installs its
  SIGTERM handler, so a check that waits for the spawn row and stops the daemon at once can
  kill it in between: the default action, no `SIGTERM` row. Bit `check-stranded.mjs`'s
  install.sh-shaped stop and start once on CI Node 22 (run 41040274972; 5 local runs green).
  Fixed: `STUB_OSASCRIPT_LINGERING` now installs the handlers before `say('spawn')`.

- **Chrome's media emulation ignores a 'hover' feature.** Chrome 154 headless:
  `Emulation.setEmulatedMedia` with `{ name: 'hover', value: 'none' }` returns no error and
  `matchMedia('(hover: none)')` stays false. `Emulation.setTouchEmulationEnabled` with
  `maxTouchPoints: 1` turns it true.
  Assert the `matchMedia` answer as setup before believing a no-hover row.

- **Deleting the last rule that reads a palette token fails the contrast suite, not the pure one.**
  `test/check-contrast.mjs` ("every palette token is referenced somewhere in the stylesheet, or
  by another token") fails on a token left in `DARK`/`LIGHT` with no reader; the Boards grid's
  `.thread-item.live` was `--warning-line`'s only one. Drop the token from both palettes, and
  from any palette comment listing it, in the same change.

- **Chrome's offline emulation refuses loopback too.** `Network.emulateNetworkConditions` with
  `offline: true` fails a navigation to the scratch daemon at `127.0.0.1` with
  `ERR_INTERNET_DISCONNECTED`, so no served page can load "with the network off". A check that
  wants a served page to load with no outside network cuts it with `Fetch.enable` instead,
  continuing the daemon's own origin and failing the rest (`networkWitness` in
  `test/browser-check-font.mjs`); a `file://` copy loads under the real offline emulation.

- **check-mcp and check-boundary fail 7 and 6 checks when run from inside a mission or background Claude session.**
  `spawnShim` inherits `process.env`, and such a session exports `CLAUDE_BOARD_CLIENT=background`,
  `CLAUDE_BOARD_OPEN_CMD` and `CLAUDE_MISSION`: no tab opens and the sdk-cli refusal passes. Run
  `env -u CLAUDE_BOARD_CLIENT -u CLAUDE_BOARD_OPEN_CMD -u CLAUDE_MISSION node test/check-mcp.mjs`
  (2026-10-29, tab-capture B2: all green that way).
- **A Ctrl press in headless Chrome on a Mac is a right-click: `contextmenu`, and no `click`.**
  `Input.dispatchMouseEvent` with `button: 'left', modifiers: 2` fires `pointerdown`,
  `mousedown`, `contextmenu`, `mouseup` and never `click`, as a real Ctrl-click does on macOS;
  Cmd (4), Shift (8) and Alt (1) still fire `click`. A control that must answer a Ctrl press
  listens for `contextmenu` with `ctrlKey` and `button === 0`.

- **A synthetic key with no character opens chrome://help.** Chrome 155 headless on a Mac: an
  `Input.dispatchKeyEvent` `rawKeyDown` Escape carrying a `nativeVirtualKeyCode` (27 or the Mac's
  own 53) and no `text` opens a `chrome://help` tab in front about 30ms later, on every press, the
  page's keydown handler having run. With no native code, with `text: '\u001b'`, or with the
  page calling `preventDefault`, it opens nothing. The tab in front blurs the driven one and
  hides it: a control shown only on `:focus-within` hides with the focus on it, and Chrome's
  focus fixup can move the focus to `body` before the window takes it back, so a focus read
  after the press flakes (2026-11-04). A native
  key code also sounds the Mac's alert, headless or not, for a key no page takes (Escape, Enter;
  2026-12-22). Send a key by its DOM key code and its character and no native code (`pressKey` in
  `test/browser-support.mjs`), and count the page targets after a press when a row reads focus.

- **A stage loaded inside `withFrameClock` reports its own fixture height on every turn of the
  clock.** `loadSrcdoc()` under the clock books the real `stageAgentScript`'s first report, so the
  next `clock.frames()` overwrites whatever height a check forged just before it (the stand-in's
  html box alone reads a synthetic 18px). Load a frame whose height the check forges BEFORE
  installing the clock: no `requestAnimationFrame` then, so it never reports at all.
- **`clock.booked` counts every animation frame the page books, not only the stage report's.**
  `test/check-stage-isolation.mjs`'s once-a-frame row asserts `booked` is 0 after one frame, so
  any new work booked off a box change (the pin re-ask, `relocateStagePins` in `src/ui.mjs`)
  turns it red even when it does nothing. Book only when there is work: that re-ask books no
  frame for a stage with no pin on it.
- **An explicit `<html>` in a stage fixture kills the stage script in the stand-in.** `parseHTML`
  of `STAGE_MARGIN_RESET + '<html data-…><body>…</body></html>' + stageAgentScript()` keeps the
  `<html>` attributes but drops the leading `<style>` and the trailing `<script>`, so the agent
  script never runs and nothing reports or posts, with no error. Declare the stage's viewport by
  setting `data-standin-scroll-height` / `-client-height` on `frame.contentDocument.documentElement`
  after `loadSrcdoc()` (`declareStageViewport` in `test/check-stage-isolation.mjs`); a `<body>`
  wrapper is safe.
- **A stage below the fold may send no height until it is scrolled to.** Chrome 154 headless, 15
  stages on one board, read 1.5s after load: one run had only the 2 in the first viewport
  reported, the next all 15, same bytes. Chrome may throttle rendering in an off-screen
  cross-origin frame, and the stage reports from `requestAnimationFrame`, so an unreported stage
  holds the 320px placeholder. A browser check scrolls each stage into view and waits for its two
  reports before measuring (`focusStage` in `test/browser-check-stage-fold.mjs`).
- **A stage's `scrollIntoView` scrolls the board too.** Measured in Chrome 154 (headless, a real
  CDP click): a table-of-contents link in a folded stage, or in an app shell's inner pane, moves
  the frame or pane and then the board, by exactly the frame's distance from the window top, so
  the target ends at the window top under the sticky header. `scrollIntoView` crosses the
  opaque-origin frame boundary; an element's or the window's own `scrollTo` stays in its box,
  which is why `scrollToAnchor` (`src/render.mjs`) moves each box itself.
- **A scroll aimed at a fractional offset stops on a whole pixel.** Chrome 154 headless, DPR 1: a
  board `scrollTo` aimed so a folded stage's target sits exactly `--head-clear` (88px) under the
  window top stopped at 5698 for 5697.75, and the frame's own scroll at 1738 for 1737.9, so the
  target landed at 87.66px, a fraction under the header. A scroll that must land a point at
  least some distance down rounds its offset down (`scrollBoxTo` in `src/render.mjs`,
  `handleStageAnchor` in `src/ui.mjs`); a check of "at least" then holds without a tolerance.
- **The stand-in's `style.height` reads `undefined` until something writes it**, where a browser
  reads `''`. A row asserting a stage still holds its 320px placeholder with
  `assert.equal(frame.style.height, '')` fails with `undefined !== ''`; compare
  `frame.style.height || ''`, or test `!frame.style.height` as the older stage rows do.
- **A probe box in the board page measures the board's own scrollbar, not a frame's.**
  `::-webkit-scrollbar { width: 11px; }` (`src/styles.mjs`) restyles every scrollbar in the page,
  and a stage's document has no such rule. Chrome 154 headless: `offsetWidth - clientWidth` on an
  `overflow: scroll` box in the page read 11 beside a frame drawing a native 15; the same box in a
  closed shadow root read 15 (a page's rules stop there), as did an `about:blank` iframe's
  document and a box with `scrollbar-color` set. `measureStageScrollbar` (`src/ui.mjs`) uses the
  shadow root. A detached box reads 0 / 0.
- **No headless switch gives overlay scrollbars on macOS.** Chrome 154:
  `--enable-features=OverlayScrollbar`, `--enable-blink-features=OverlayScrollbars` and
  `--enable-overlay-scrollbar` all left a native bar at 15px, and `--hide-scrollbars` zeroes
  every bar, the restyled 11px one included, so it is no overlay bar either. Behaviour that
  differs only beside an overlay bar is checked on declared numbers in the stand-in
  (`withScrollbar` in `test/check-stage-lens.mjs`) or by eye on a trackpad Mac. [Untried: the
  macOS defaults override `-AppleShowScrollBars WhenScrolling`, the overlay counterpart of what
  `classicScrollbars` passes; see "Headless Chrome's scrollbars follow the Mac's Show scroll bars
  setting".]
- **The cascade resolver cannot see a sibling combinator or an inline style.**
  `resolveComputedProperty` splits a selector on whitespace, so `~` is a compound it cannot
  parse and a quoted attribute value with a space in it (`[style*="height: 600px"]`) breaks in
  two; either way the rule never matches. `el.style.height = ...` is not reflected into the
  `style` attribute either. A rule keyed on one of those reads as absent in every stand-in
  check: key it on a class the page writes (`.stage-scrolls`, written by `markStageScrolls`
  while a stage's mock is taller than its box), which the resolver does see.
- **The stand-in has no `offsetWidth`, `clientWidth`, `attachShadow`, `remove()` or
  `removeChild`.** A width a check needs is declared on `Element.prototype` for the length of
  one row and deleted in a `finally` (`withScrollbar`); a node is taken out with a bare
  `replaceWith()`, the way `src/ui.mjs` already does it.
- **The worktree hook refuses Chrome launched from the shell.** A quoted program path (Chrome's
  has a space) and a `perl -e 'alarm N; exec @ARGV'` wrapper are both refused as "cannot be
  shown not to be git". Write a probe script into the worktree and `spawnSync(CHROME, [...],
  { timeout })` from node. `--dump-dom` with `--virtual-time-budget` prints the DOM and then
  does not exit: read `stdout` off the timed-out result.
- **A check piped through `grep` reports no exit code in a worktree agent.** The hook refuses
  a command that reads `$pipestatus[1]` ("evaluates $pipestatus[1] arithmetically"), and zsh
  leaves bash's `${PIPESTATUS[0]}` empty. Send the run to a log in the worktree and read `$?`
  straight after it (`node test/x.mjs > .x.log 2>&1; echo "exit $?"`), then grep the log and
  delete it before committing.
- **The stand-in's default `getBoundingClientRect` is an 18px box, never a zero one.** A row
  that measures page chrome (`.send-bar`, `.questions-left-pill`) declares every box the code
  reads, a zero one for what the page hides, or an undeclared element counts as showing.
- **A text swap over `test/` also rewrites child programs held in template literals**
  (2026-10-12). Several checks write a child script or stub to disk from a string
  (`test/check-stranded.mjs`'s reporter child, `test/install-harness.mjs`'s health stub). A
  `perl -pi` swap of an inline wait for `sleep(N)` reached into the stranded child, where
  `test/support.mjs`'s `sleep` does not exist: `ReferenceError`, and only a run showed it.
  The same shape fools a line grep the other way: `const repoRoot = process.argv[4];` inside
  the install stub's source reads as a top-level declaration of the check file. After a
  mechanical edit, run every touched file, and read a grep hit's surroundings before
  believing it.
- **Two branches that each pass `test/check-comments.mjs` can fail it merged** (2026-10-12).
  A comment that credits a helper to another check file ("test/check-stranded.mjs's
  `withGrace`") stays green while that name still appears in the cited file, and goes red
  once the name leaves it. One branch deleting the helper and another still citing it are
  each green alone. Re-run the check on the merged tip, not only on each branch.
- **A row the other branch moved into a file you never touched merges clean and goes red**
  (2026-10-12). The test audit moved the amend-push row out of `test/check-page-board.mjs`
  into `test/check-amend-integrity.mjs`, and added lens presses to it and to
  `test/check-anchor-push.mjs`, all through `.expand-btn`. The branch that replaced that class
  with `.pull-out` never touched either file, so `git merge` reported no conflict in them and
  three rows failed. A conflict list is not the list of files a merge breaks: after one, grep
  the merged tree for every name the branch retired (`grep -rn "expand-btn" test/`) and run
  the whole suite.
- **A shell loop that runs check files is refused in a worktree agent** (2026-10-12).
  `for f in a b; do node test/$f.mjs > $f.log 2>&1; done` is refused ("runs node with a value
  computed at runtime"), though the same loop over `node --check $f` runs. Run several files
  from a node script in the worktree that `spawnSync`s each one and prints its exit code, or
  one plain command per file.
- **A falsified row can be red for a reason beside the one being proved** (2026-10-12). A row that
  asserts two facts goes red on the first alone, so a red row does not say which one the mutation
  broke. Read the failing row's own lines (the runner prints them to stderr) before reporting
  what a mutation showed.
- **A row of zeros measures `ch` short of the unit Chrome lays out** (2026-10-19). Headless
  Chrome, the board's 14px body font: `max-width: 72ch` laid out a 635px box (8.82px a ch), while
  a span of 100 zeros in the same computed font measured 8.67px a zero, so the box read 73.2ch.
  A measure set right at a check's ceiling (80ch in CSS against 80 probe zeros) fails by that
  1.7%. `test/browser-check-round-width.mjs` holds prose to 80ch of the probe; the stylesheet
  sets 72ch, which leaves the room.
- **A press on a video's native controls never reaches the page, not even its capture phase**
  (2026-10-19). Headless Chrome 154, a CDP press on the timeline of a `<video controls>` in a
  stage: the video seeked, and capture listeners on the stage's `document` and bubble listeners on
  its `window` heard no `pointerdown`, `mousedown`, `pointerup`, `mouseup` or `click`, only the
  timeline's `input` (retargeted to the video) and `seeking`. A `preventDefault` anywhere in the
  page therefore cannot stop a control from seeking or playing. To keep a press off the controls,
  take `controls` away (the stage does it in comment mode); with no controls the same press arrives
  as an ordinary click on the video. Held again in Chrome 155.0.8059.80 by
  `test/browser-check-video.mjs`'s press row, which finds the timeline with `DOM.getDocument`
  (`pierce: true`) from the stage's own target: a node whose `pseudo` is
  `-webkit-media-controls-timeline`, one per video, so the search starts at the video's own node or
  it finds a sibling's (a bare video draws a `display: none` panel with no box).
- **`check-install.mjs`'s time is process starts across some 60 `install.sh` runs, not one slow
  step** (2026-10-19). It ran 168s to 240s on jerry-m6 against the suite's 180s per-check deadline
  (`test/run.mjs` still estimates ~48s), so `npm run check` could report a timeout with every row
  green. Timed by row and by traced `install.sh` line: each run took 2s to 3s, and a run that
  rebuilt nothing spent most of its 2s starting processes, about 60ms per node start: a dozen of
  `install.sh`'s own node calls (hashing, `node --version`), six launchctl stub calls and four
  client CLI stub calls, all node, plus the bootstrap retry's half-second sleep, which the stub
  forced on every run by refusing the first bootstrap after any bootout. 35 bundle builds took
  about 0.65s each. The stubs are now sh and awk, and refuse a bootstrap only after a bootout of a
  loaded job, as launchd does: 168s to 117s back to back on the same Mac. The check prints its own
  time last. What is left is `install.sh`'s own node calls (about 0.75s a run) and its builds:
  measure those first if it creeps back. To time a script under macOS's bash 3.2, which has no
  `EPOCHREALTIME` and no `BASH_XTRACEFD`: run it under `bash -x` from a node wrapper that splits
  the trace lines (a marked `PS4`) off stderr and stamps each as it arrives.
  Crept back (2026-10-28): 163s alone, green, and past 180s under `npm run check`'s 4-wide pool
  on a loaded jerry-m6, with `install.sh` and the check unchanged. Again 2026-10-29: killed at
  180s in the pool on a merge tip that touched neither, 104 rows green run alone.
  Cut and split (2026-12-07): the bundles' notify.o and menubar.o compiles, half the cc time,
  come from one cache per file (`STUB_CC_CACHE`), and the cases run as five check files
  (`test/check-install*.mjs` over `test/install-harness.mjs`), 19 s to 42 s each alone at load
  11 to 17. Still about 1.6 s a run: `install.sh` starts node some seven times a run to hash its
  stamp inputs. A case that reinstalls over an earlier install stays in that install's file.
  The cache stays per file: one shared by the whole run was weighed and dropped, since a pair of
  compiles costs about 1.1 s on jerry-m6 and sharing would save four pairs across files that run
  side by side, about a second of wall time, for the suite's one shared path. The tamper check's
  rebuild runs the real cc: the cache keys a compile without its build directory, so only a real
  recompile proves a rebuild reproduces the signed bytes.
- **A stage frame that leaves the document loads again, and a Send's push used to take every
  frame out** (2026-10-19). Chrome 155: `applySubmittedPush` swapped the whole round section, so a
  video paused at 1.4s came back at 0 after a Send, and `el.replaceWith(el)` is no safe no-op
  either (the DOM removes the node and inserts it again). A push keeps a frame only by leaving it
  attached and making the markup over around it (`swapKeepingStages` in `src/ui.mjs`), and keys it
  on the stage's sha, not its block id: an amend re-mints the ids of blocks nested in the block it
  re-posts (`resolveBlockId` in `src/board.mjs`), so a context stage comes back under a new id.
  The tab's catch-up read on every connect fetched the whole page again too, doubling each load
  of a large stage, until it asked for `?stages=held`.
- **A one-line command that mixes `git show … > file`, a heredoc and a run is refused in a worktree
  agent** (2026-10-19). The hook answered "too complex to verify that it stays inside the worktree"
  to `git show HEAD:src/server.mjs > src/x.mjs && cat > probe.mjs <<EOF … EOF && node probe.mjs`.
  The same three steps as separate calls (the `git show` redirect alone, the probe written with the
  Write tool, then `node probe.mjs`) all ran. A probe of the pre-change code imports such a copy
  from `src/` so its relative imports resolve, and both files are deleted before committing.
- **`scrollbar-gutter: stable` reserves nothing on an overlay-scrollbar Mac, yet the restyled
  bar takes 11px.** `::-webkit-scrollbar { width: 11px }` (`src/styles.mjs`) gives a scrolling
  page an 11px bar even under overlay scrollbars, where the gutter rule reserves 0 on a page that
  does not scroll, so a short view and a long one differ by 11px. The home views use
  `overflow-y: scroll` on the root instead (Chrome 155 headless, jerry-m6, 2026-10-28;
  `test/browser-check-topbar.mjs` runs both scrollbar kinds).
- **`documentElement.clientWidth` read in a module script can predate the root's scrollbar.**
  The index's first `measureDocWidth` read 1440 on a 1440 window whose root had
  `overflow-y: scroll` (true width 1429), so the centred `--doc-w` wash overflowed by half the
  difference and the page scrolled sideways 6px. Re-measure on the root's `ResizeObserver` and on
  `load`, not only on `resize`.
- **A `file:` page cannot read its own sibling stylesheet's rules back.** `sheet.cssRules` on a
  Finder-opened archive's `styles-<hash>.css` throws `SecurityError` (Chrome 155, 2026-11-11):
  each `file:` URL is its own opaque origin. So anything that copies the page's CSS as text
  (Download round's file, `pageCssText` in `src/ui.mjs`) works served and not from disk;
  Download round is hidden under `body.readonly` for that reason.
- **A click or key that navigates can fail its own DevTools call.** A `mouseReleased` that
  clicks a link-like card, or a `keyDown` Enter on one, may answer
  `{"code":-32000,"message":"Not attached to an active page"}` because the page is already
  leaving, and so may a `Page.getNavigationHistory` read in the gap. Send Enter as its key-down
  alone, and tolerate that one error on the press and on the read
  (`test/browser-check-missions.mjs`'s `landedAt`, `test/browser-support.mjs`'s `pressKey`).

- **Every worktree shares one record of resolved conflicts** (2026-12-22). With `rerere` on, a
  merge in one worktree replays how another worktree resolved the same hunk, with no marker left and
  only a "Recorded resolution" line: here it brought in a check file another branch had yet to
  commit. After a merge, diff each file git names as conflicted against both parents
  (`git diff HEAD^1 -- <file>`), marked or not.
- **A full-page shot of a scrolling board paints the send bar over its foot.**
  `Page.captureScreenshot` with `captureBeyondViewport` and a clip taller than the window lays the
  page out at the window's height, so the sticky send bar lands over whatever sits at
  the window's foot, here the last compare card's pictures. Open the tab taller than the board and
  clip to the last card's bottom (`test/browser-check-compare-head.mjs`'s `--shot`).

- **A deadline kept alive by reports every 100 ms lapses on a slow runner.** A check that held a
  moving round's deadline past the wait ceiling with `activity` reports every 100-150 ms against
  a 600 ms wait went red on a macOS CI runner (Node 24, 2026-11-04): one stall longer than the
  wait let the stored deadline pass, so the deadline, not the ceiling, ended the wait, 2 ms short.
  Give the deadline seconds past the ceiling instead: a wait of 20-40 s under a 3 s
  `CLAUDE_BOARD_WAIT_CEILING_MS` and one report that moves it (the ceiling cases in
  `test/check-http.mjs` and `test/check-mcp.mjs`). The move must clear the minimum, a fortieth
  of a short wait (`deadlineMoveMinMs`, `src/server.mjs`).

- **`src/styles.mjs` takes no raw color outside its token blocks.** `check-pure.mjs` ("no rule
  outside a token block carries a raw hex or rgba literal") failed a thumbnail's remove control
  painted `rgba(0, 0, 0, 0.55)` as the approved render had it (2026-11-11). Build the look from
  the palette's tokens (`var(--ink)` on `var(--panel)` with an `opacity`) or add a token to both
  palettes; a render's literal is a reading of the look, not a value to paste.

- **Chrome measures a closed `<details>` on the shown screen, and not one on a hidden screen.**
  A closed Before's content is `content-visibility: hidden`, which a read in Chrome lays out
  anyway: the shown screen's never-opened Before saved at the board's width without the fix,
  and only the one on a screen the strip hides read width 0 (2026-12-07,
  `test/browser-check-download.mjs`). A check of something closed puts one where the page also
  hides it; another engine may lay out neither.
- **A devtools press sent as a menu opens over a stage lands in the stage under it.** The browser
  hands a press to the frame it last drew there: at 390px, 8 of 60 presses on the corner menu's
  Show, sent within 60 ms of the menu, focused the mock and pressed nothing; after 300 ms, 0 of 60
  (2026-12-23, `test/browser-check-show.mjs`). `elementFromPoint` names the menu all the while.
- **The DOM stand-in never returns from a selector with a space in a quoted value.**
  `querySelectorAll('[data-part="Your steps"]')` ran until the check was out of memory
  (2026-12-23, `test/check-show.mjs`). Select on the tag or the bare attribute and compare
  `getAttribute` in a `find`.
- **Emulated print media cannot split a scroll box.** `Emulation.setEmulatedMedia` with the body
  laid out as page-sized columns (the download check's `pagesExpr`) never breaks inside a box that
  scrolls, so a table row or code box split shows only in a real PDF (2026-11-12).
- **A devtools mouse wheel over an artifact can hang the next `Runtime.evaluate`.** A wheel
  sent to a full-page artifact once ended in an evaluate that never answered (2026-11-12).
  Scroll the artifact through its own target instead: `artifactSession` in
  `test/browser-check-download.mjs`, then `window.scrollTo` there.
- **A print break rule is only tested where a page's edge falls inside an item.** Two lines must
  stay either side of a break (`orphans`, `widows`), so an item under four lines is never split
  whatever the rules say, and a fixture of short, equal items stays green with its
  `break-inside: avoid` deleted (2026-11-12). An option's label and description are one
  `inline-flex` box (`.opt-main`) no page can part; only a preview under them can be. The download
  check's `contestedKinds` asserts an edge fell inside each kind it claims.
- **Shortening a stage's document for a read pulls a reader at its end up.** A forced layout
  clamps the scroll offset at once: with the band's padding taken off to measure the artifact
  alone, a reader at 2276px landed on 2200px and stayed there after the padding came back
  (2026-11-12). Putting the offset back is no cure: a `scrollTop` assignment follows the
  artifact's own `scroll-behavior`, so a smooth-scrolling one animates back, and an artifact
  scrolling in an inner pane is not reached at all. So the stage reports its height with the
  band's padding in place (`reportHeight`).
- **A download Chrome calls completed can still stand under another name.** On a loaded machine
  `Browser.downloadProgress` said `completed` while the folder held `downloads.html`, or the event
  was the download before, and the check read the wrong file (2026-12-22). Match the event's `guid`
  to `Browser.downloadWillBegin` and wait for its `suggestedFilename`
  (`test/browser-check-download.mjs`, `waitForDownload`).
- **A whole script tag in a string of the client script reads as a file the page names.**
  `test/check-assets.mjs` ("a page already on disk still opens correctly from Finder") lists every
  file a page names, the text of `src/ui.mjs`'s `ui` included, and so of every function it embeds
  by `.toString()` (`src/round-export.mjs`, `src/badge.mjs`). A string literal that spells a script
  tag with a `src` whole fails it with "the stand-in still references something" (2026-11-16, the
  saved mock). Spell the tag in parts: `'<' + 'script'`, `'</' + 'script>'`.
- **Every `fetch(` in the client script is counted and named.** `test/check-pure.mjs` ("mode
  detection is synchronous") counts the `fetch(` calls in `ui`, embedded functions included,
  matches each by its argument's text, and wants each one's function to open on
  `if (readonly) return;` (2026-11-16, the saved mock's read of the diagram library). A new read,
  or a renamed argument, fails it until the count, the comment and the guard row there say what
  it is.
- **An inner pane loses its place when its frame changes size, and a hidden frame hears of it
  late.** Chrome keeps what stands at a page's top through a reflow (scroll anchoring), but not in a
  pane whose own height is in viewport units: a mock with a `100vh` pane came back from full size
  109px off (Chrome, 1288px). The stage script keeps the place itself (`holdPlace`, `src/render.mjs`).
  And a sandboxed frame under `visibility: hidden` takes its new size only once it is shown, so a
  check waits for `innerWidth` inside it before it reads a place.
- **Chrome lists an address a policy refused among the page's requests, and not a `file:` one it
  loaded.** `performance.getEntriesByType('resource')` on a page opened from disk held the two
  `file:` addresses its policy refused, and neither once the policy was gone and both loaded
  (2026-11-16). So "nothing fetched" proves nothing about a `file:` address: read the element's
  own `load` or `error`, and the page's `securitypolicyviolation` events, whose `blockedURI` for
  a `file:` address is the bare word `file`.
- **Node drops headers past its count limit, silently on older releases.** 2026-11-24: 1100 short
  headers ahead of `x-forwarded-for` read it as undefined on 22.23.1 and 24.18.0 and answered 431 on
  26.13.1. A security row that depends on a header being seen runs on an older Node too, and
  `startServer` sets `maxHeadersCount = 0`.
- **Mermaid's empty tooltip is 6px of content past the end of the document.** 2026-11-24: its
  `div.mermaidTooltip` (absolute, opacity 0, no `top`) counts in `scrollHeight` only while the
  document overflows, so a stage's frame flipped between two heights forever. The prelude pins it to
  the top. A headless Chrome with overlay bars does not show such a loop; classic bars do
  (`withChrome({ classicScrollbars: true })`), and so does WebKit.
- **A stage's lent library is exactly two tags.** `stageOwnSource` (`src/round-export.mjs`) reads it
  as two to give a mock its own file back, so anything else the prelude adds goes in its script.
- **A WKWebView probe sees the login page and hides.** A window never ordered in runs no animation
  frames (`orderBack` at x:-20000 does), and the cookie only lands in
  `WKWebsiteDataStore.nonPersistent()`; `-AppleShowScrollBars` on its command line sets the bars.
- **`check-install.mjs` can outrun `test/run.mjs`'s 180 s per-file timeout on a loaded Mac.**
  2026-11-09: 151 s in one full run, then `FAIL check-install.mjs — timed out after 180s` in
  the next, on a change touching no install code; alone it passed in 165 s. Rerun it alone
  (`node test/check-install.mjs`) before reading the timeout as a regression. First bite 2026-11-09.
- **`test/dom-stand-in.mjs` resolves neither `>` nor `:has()`.** A selector with either matches
  nothing (`parseCascadeCompound` returns null), so a rule behind one has no suite row: write a
  descendant selector in a check, and hold a `:has()` rule in a browser check. First bite 2026-11-15.
- **Mermaid empties a diagram's element as it claims it**, before it draws and long before a script that
  comes after can read it: the source is gone from the element, `data-processed` is on it. Read the source
  off the nodes a `MutationObserver` reports as removed (`stageMermaidPrelude`, `src/render.mjs`, keeps it in
  `window.__cbSources`). A comment on a part around a diagram needs it, since its words are matched against the
  stored html. 2026-12-24.
- **A stage fixture holding `pre.mermaid` loses its inline SVG on a live board**, not in an
  archive (the board's diagram engine seems to claim the node; not confirmed). Use another element
  (`figure.diagram`) in a mock fixture. First bite 2026-11-15.
- **`examples/` after a `src/` change:** `node examples/sample-board.mjs` deletes the old hashed
  `ui-*.js` and `styles-*.css` on disk; stage `examples` whole so the index drops them, and settle
  a merge conflict there by regenerating. First bite 2026-11-15.
- **The main checkout's uncommitted `QUIRKS.md` blocks the fast-forward after a merge that touched it.**
  `git merge --ff-only origin/main` aborts, and `./install.sh` then installs the old build. Stash the
  file, fast-forward, pop, keep both sides of any overlap, and check every added line survived.
  First bite 2026-11-16.
- **An install after a merge needs a person at the screen, and the session must say so first.**
  Without the certificate `claude-board-sign`, any change to the bundle's bytes re-signs it as a new
  app and costs the Documents grant (see "Where the clone
  lives silently sets the installer's health budget"); `install.sh` waits two minutes for the click,
  then exits 1 with the daemon blocked and the board down for every session. After #15 nobody was
  told and it stayed down about twenty minutes. Before `./install.sh`: tell the person macOS will
  ask to allow claude-board access to Documents, and run it only once they are there. First bite
  2026-11-16.
  macOS asks for each kind of folder at its first read, Documents and then removable volumes, and the
  board answers nobody until someone clicks: on 2026-12-29 the first read on an external disk came at
  12:31, two hours after the install of 10:20, and the board was down until 12:51. So while the person
  is still there, have the board read one file on the external disk too.
  With the certificate (`INSTALL.md`, ADR 188) the first signing needs the person as well: the Mac's
  password and Always Allow within two minutes, else the install stops and the board runs on as it was,
  then those folder clicks one last time. Later installs should need nobody, but only the next real
  update shows it: until one has, have the person there. `security find-identity -p codesigning`
  says whether this Mac has the certificate.

- **A headless copy of the installed Chrome takes the front from the reader's own.** macOS registers
  `/Applications/Google Chrome.app --headless=new` as "Google Chrome", windowless and in front, so
  the reader's Chrome looks frozen until the copy ends. `test/chrome-path.mjs` picks a Chrome for
  Testing from Puppeteer's or Playwright's cache first, an app of its own. That one needs
  `--use-mock-keychain`: without it the first `Network.setCookie` waits on the login keychain.
  2026-12-22.
- **A synthetic Escape or Enter with the Mac's own key code sounds the system alert**, headless too,
  when no page takes the key: 13 beeps in one run. `pressKey` in `test/browser-support.mjs` sends no
  `nativeVirtualKeyCode`. 2026-12-22.
