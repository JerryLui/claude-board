// The page kit: the one look of a go page and a landing. A builder sends plain HTML
// with the class names PROTOCOL.md's "The page kit" lists, no style and no script of its
// own; src/render.mjs writes this stylesheet and script into each html stage of a round
// its post named and each of its strip's pictures (`isKitPicture`), and into no other. A
// sealed frame reads nothing from the board, so the colours come in as the board's own values
// (`palettes`, src/styles.mjs) and Inter by message (`kitFaces`), once per tab rather than
// once per stage.
//
// `kitClient` and `graphDrawing` are spliced into a stage by `.toString()`, and `graphDrawing`,
// `kitFileStyle` and `graphInFile` into the page's own script, so each names nothing outside
// itself.

import { fadingEdges } from './fading-edges.mjs';
import { hoodPalette, interFaces, palettes } from './styles.mjs';

/** Inter as the board's own '@font-face' rules, for src/ui.mjs to send a kit stage. */
export const kitFaces = interFaces;

const SHARED = ['--bg', '--panel', '--ink', '--ink-2', '--muted', '--accent',
  '--go', '--go-soft', '--land', '--land-soft'];
const shared = palette => Object.fromEntries(SHARED.map(name => [name, palette[name]]));

/** The kit's colours per theme, and those of the band that says how it is built, whose
 * ground is dark in both. `--good`, `--warning` and `--critical` are the board's hues,
 * light ones a step darker where a tint of their own sits under them. */
export const kitPalettes = {
  light: {
    ...shared(palettes.light), '--on-go': '#ffffff', '--on-land': '#ffffff',
    '--band': '#e3e8f3', '--tone': '#d9dfed', '--raise': '#ffffff',
    '--good': '#00702d', '--good-soft': 'rgba(0, 117, 48, 0.11)',
    '--warning': '#7a4f00', '--warning-soft': 'rgba(150, 98, 0, 0.14)',
    '--critical': '#b01a1a', '--critical-soft': 'rgba(184, 27, 27, 0.09)',
    '--fill': '#f1bb4f', '--on-fill': '#2b1d00',
    '--line': 'rgba(20, 25, 39, 0.16)', '--dash': 'rgba(20, 25, 39, 0.3)',
    '--node': '#d9dfed', '--node-stop': '#fbefd6', '--node-line': '#7f8fae',
    '--go-node': '#dcf0f9', '--land-node': '#ece5fd', '--graph-ground': palettes.light['--bg'],
  },
  dark: {
    ...shared(palettes.dark), '--on-go': '#062030', '--on-land': '#170c36',
    '--band': '#101725', '--tone': '#1a2335', '--raise': '#141c2b',
    '--good': '#5bdb90', '--good-soft': 'rgba(86, 214, 138, 0.13)',
    '--warning': '#eab856', '--warning-soft': 'rgba(229, 176, 77, 0.15)',
    '--critical': '#f58a8e', '--critical-soft': 'rgba(240, 117, 122, 0.13)',
    '--fill': '#eab856', '--on-fill': '#150f02',
    '--line': 'rgba(255, 255, 255, 0.16)', '--dash': 'rgba(255, 255, 255, 0.32)',
    '--node': '#1c263a', '--node-stop': '#2d281d', '--node-line': '#64789b',
    '--go-node': '#0f2a3a', '--land-node': '#241c40', '--graph-ground': palettes.dark['--bg'],
  },
  hood: hoodPalette,
};

const tokens = palette => Object.entries(palette).map(([name, value]) => `${name}:${value}`).join(';');

const glyph = (shapes, width = 2) => `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`)}")`;

const GLYPHS = {
  go: glyph('<path d="M5 21V4M5 4.5c4-2.4 8 2.4 14 0v9.5c-6 2.4-10-2.4-14 0"/>'),
  landing: glyph('<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="13" r="2.5"/><path d="M6 7.5v9M6 8c0 4 4 5 9.5 5"/>'),
  no: glyph('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>', 2.4),
  yes: glyph('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 2.4),
  minus: glyph('<path d="M5.5 12h13"/>', 2.6),
  plus: glyph('<path d="M12 5.5v13M5.5 12h13"/>', 2.6),
  pen: glyph('<path d="M5 19l1-4L16.2 4.8a1.8 1.8 0 0 1 2.6 0l.4.4a1.8 1.8 0 0 1 0 2.6L9 18l-4 1z"/>'),
  person: glyph('<circle cx="12" cy="8" r="3.6"/><path d="M5 20c0-4 3-6.2 7-6.2s7 2.2 7 6.2"/>'),
  agent: glyph('<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 8V4.5M9.5 13v1.4M14.5 13v1.4"/>'),
  warn: glyph('<path d="M12 8v5M12 16.4v.1"/><path d="M10.4 4.4L3 17.2A1.9 1.9 0 0 0 4.6 20h14.8a1.9 1.9 0 0 0 1.6-2.8L13.6 4.4a1.9 1.9 0 0 0-3.2 0z"/>'),
  open: glyph('<path d="M9.5 6l6 6-6 6"/>'),
  copy: glyph('<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V7A2.5 2.5 0 0 0 13 4.5H7A2.5 2.5 0 0 0 4.5 7v6A2.5 2.5 0 0 0 7 15.5h1.5"/>'),
  out: glyph('<path d="M8 16L18 6M9.5 6H18v8.5"/>'),
};

const mask = (name, size) => `-webkit-mask:var(--i-${name}) center/${size} no-repeat;mask:var(--i-${name}) center/${size} no-repeat`;
const MONO = 'ui-monospace,"SF Mono",Menlo,Consolas,monospace';
const HOOD_GRID = 'rgba(160,200,255,.05)';

const KIT_CSS = `
*{box-sizing:border-box}
html{background:none;overflow-x:hidden;-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;color:var(--ink);font:16px/1.6 Inter,-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;font-feature-settings:"cv05" 1,"ss01" 1;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;overflow-wrap:break-word}
h1,h2,h3,h4,p,ol,ul,dl,dd,figure,pre{margin:0;padding:0}
small{font-size:inherit}
.spoken{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
a{color:var(--accent);text-underline-offset:3px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
img{max-width:100%;height:auto}
code{font:.875em/1.5 ${MONO};background:var(--tone);color:var(--ink);padding:.12em .42em;border-radius:5px;overflow-wrap:anywhere}
h1{font-size:46px;line-height:1.08;letter-spacing:-.03em;font-weight:700;margin-top:24px;max-width:21ch;text-wrap:balance}
h2{font-size:28px;line-height:1.2;letter-spacing:-.022em;font-weight:700}
h3{font-size:18.5px;line-height:1.35;letter-spacing:-.012em;font-weight:600}
h4{font-size:19px;line-height:1.35;letter-spacing:-.012em;font-weight:600}
.sub{font-size:16px;color:var(--muted);margin-top:6px;max-width:66ch}
.lead{font-size:20px;line-height:1.5;color:var(--ink-2);margin-top:18px;max-width:54ch;text-wrap:pretty}
.part{padding:52px 64px}
html:not([data-kit-show]) :is(.hero,.story,.part)+.part{padding-top:0}
[data-bit]+[data-bit]{margin-top:58px}

.hero{padding:60px 64px 52px;display:grid;grid-template-columns:minmax(0,1fr) 372px;gap:56px;align-items:center}
.hero>:only-child{grid-column:1/-1}
.kind{position:relative;min-height:38px;padding-left:50px;display:flex;align-items:center;gap:12px;font-size:16px;font-weight:600;color:var(--k)}
.kind::before,.kind::after{content:"";position:absolute;left:0;top:0;width:38px;height:38px;border-radius:11px}
.kind::before{background:var(--k)}
.kind::after{background:var(--on-k);${mask('page', '21px')}}
.kind small{color:var(--muted);font-weight:500}

.turn{display:grid;gap:10px}
.turn>*{position:relative;padding:20px 22px 20px 82px;border-radius:18px;background:var(--band)}
.turn>*::before,.turn>*::after{content:"";position:absolute;left:22px;top:20px;width:44px;height:44px;border-radius:50%}
.turn .today::before{background:var(--critical-soft)}
.turn .today::after{background:var(--critical);${mask('no', '22px')}}
.turn .after{background:var(--good-soft)}
.turn .after::before{background:var(--good)}
.turn .after::after{background:var(--bg);${mask('yes', '22px')}}
.turn small{display:block;font-size:14px;color:var(--muted);line-height:1.3}
.turn .after small{color:var(--ink-2)}
.turn b{display:block;font-size:21px;font-weight:700;letter-spacing:-.02em;line-height:1.25;margin-top:1px}
.turn p{font-size:15px;line-height:1.45;color:var(--ink-2);margin-top:5px}
.chips{list-style:none;display:flex;gap:7px;flex-wrap:wrap;margin-top:9px}
.chips li{font-size:14px;font-weight:600;line-height:1.5;padding:4px 11px;border-radius:8px;background:var(--k-soft);color:var(--k)}
.turn .today .chips li{background:var(--tone);color:var(--ink-2)}
.turn .after .chips li{background:none;box-shadow:inset 0 0 0 1.5px var(--dash);color:var(--ink)}
.chips li.off{text-decoration:line-through}
.turn .after .chips li.off{color:var(--ink-2)}

.verdicts{list-style:none;display:grid;gap:20px}
.verdicts li{position:relative;padding-left:60px;min-height:44px}
.verdicts li::before,.verdicts li::after{content:"";position:absolute;left:0;top:0;width:44px;height:44px;border-radius:50%}
.verdicts li::before{background:var(--tone)}
.verdicts li::after{background:var(--ink-2);${mask('open', '22px')}}
.verdicts .good::before{background:var(--good)}.verdicts .good::after{background:var(--bg);${mask('yes', '22px')}}
.verdicts .warn::before,.verdicts .mine::before{background:var(--fill)}
.verdicts .warn::after{background:var(--on-fill);${mask('warn', '22px')}}
.verdicts .mine::after{background:var(--on-fill);${mask('person', '22px')}}
.verdicts .bad::before{background:var(--critical-soft)}.verdicts .bad::after{background:var(--critical);${mask('no', '22px')}}
.verdicts b{display:block;font-size:20px;font-weight:700;letter-spacing:-.02em;line-height:1.25}
.verdicts p{font-size:15px;line-height:1.45;color:var(--ink-2);margin-top:3px}

.story{padding:12px 64px 60px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:64px}
.story>*{margin-top:0!important}
.story h2{margin-bottom:12px}
.story p{font-size:18.5px;line-height:1.6;color:var(--ink-2);text-wrap:pretty}
.story p+p{margin-top:12px}
.decided{list-style:none;display:grid;gap:13px;counter-reset:n}
.decided>li{position:relative;padding-left:32px;font-size:17px;line-height:1.5;color:var(--ink-2)}
.decided>li::before{counter-increment:n;content:counter(n);position:absolute;left:0;font-weight:700;color:var(--k);font-size:18px}
.decided b{color:var(--ink);font-weight:600}

.cards{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:36px;margin-top:28px;counter-reset:n}
.cards>li::before{counter-increment:n;content:counter(n);display:block;font-size:50px;line-height:1;font-weight:700;letter-spacing:-.05em;color:var(--k);margin-bottom:14px}
.cards h3{font-size:18px;line-height:1.3}
.cards p{font-size:15.5px;line-height:1.5;color:var(--ink-2);margin-top:4px}
.result{position:relative;list-style:none}
.cards p.result{padding-left:34px;margin-top:14px;color:var(--ink);font-weight:500}
.result::before,.result::after{content:"";position:absolute;left:0;top:0;width:24px;height:24px;border-radius:50%}
.result::before{background:var(--tone)}.result::after{background:var(--ink-2);${mask('open', '13px')}}
.result.good::before{background:var(--good-soft)}.result.good::after{background:var(--good);${mask('yes', '13px')}}
.result.warn::before{background:var(--warning-soft)}.result.warn::after{background:var(--warning);${mask('warn', '13px')}}
.result.bad::before{background:var(--critical-soft)}.result.bad::after{background:var(--critical);${mask('no', '13px')}}
.cards .proof{margin-top:16px;font:13.5px/1.7 ${MONO};color:var(--ink-2);overflow-wrap:anywhere}
.proof b{font-weight:600;color:var(--good)}.proof i{font-style:normal;color:var(--warning)}

.picks{list-style:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:32px 40px;margin-top:20px}
.picks>li{font-size:15.5px;line-height:1.55;color:var(--ink-2)}
.picks p{margin-top:5px}
.picks h3{color:var(--ink)}
.picks em{font-style:normal;font-weight:600;color:var(--muted)}
.tag{display:inline-block;font-style:normal;font-size:14px;font-weight:600;line-height:1.5;padding:3px 11px;border-radius:999px;background:var(--tone);color:var(--ink-2)}
.tag.good{background:var(--good-soft);color:var(--good)}.tag.warn,.picks em.tag,.decided em.tag{background:var(--warning-soft);color:var(--warning)}
.tag.bad{background:var(--critical-soft);color:var(--critical)}.tag.k{background:var(--k-soft);color:var(--k)}

.hood{${tokens(kitPalettes.hood)};color:var(--ink);background-color:var(--bg);background-image:linear-gradient(${HOOD_GRID} 1px,transparent 1px),linear-gradient(90deg,${HOOD_GRID} 1px,transparent 1px);background-size:28px 28px;padding:60px 64px 64px}
.hood h2{font-size:34px}
.hood [data-bit]>h3:first-child{font-size:22px;letter-spacing:-.016em}
.head{display:flex;justify-content:space-between;align-items:flex-end;gap:24px;flex-wrap:wrap}
.head>:first-child{flex:1 1 420px}
.key{list-style:none;display:flex;gap:20px;align-items:center;flex-wrap:wrap;font-size:14px;color:var(--muted)}
.key li{display:flex;align-items:center;gap:8px}
.key li::before{content:"";width:13px;height:13px;border-radius:50%;background:var(--node)}
.key .new::before{background:var(--k)}.key .changed::before{background:var(--k-node);box-shadow:inset 0 0 0 2px var(--k)}
.key .stop::before{background:var(--node-stop);box-shadow:inset 0 0 0 2px var(--warning)}
.key .removed::before{box-sizing:border-box;background:none;border:2px dashed var(--critical)}

.graph{margin:38px -36px 0}
.graph figcaption{font-size:15px;color:var(--muted);margin-bottom:14px}
foreignObject div[style*="break-spaces"]{max-width:none!important}
pre.mermaid{font:13.5px/1.65 ${MONO};color:var(--ink-2);white-space:pre-wrap;overflow-wrap:anywhere}
pre.mermaid[data-processed]:not([data-raw]){color:transparent;max-height:320px;overflow:hidden}
pre.mermaid[data-drawn]{max-height:none!important;color:inherit!important;white-space:normal;overflow:visible!important}
pre.mermaid[data-raw]{position:relative;border-radius:14px;background:var(--tone);padding:16px 54px 16px 18px}
.kit-drawn{overflow-x:auto;overflow-y:hidden;overflow-wrap:normal}
${fadingEdges(':is(.kit-drawn,.kit-lines)')}
.kit-drawn svg{display:block;margin:0 auto;max-width:none!important;font-family:Inter,system-ui,sans-serif!important}
.kit-drawn p{margin:0;font-size:inherit;line-height:inherit;color:inherit}
.kit-drawn .node rect,.kit-drawn .node polygon,.kit-drawn .node path,.kit-drawn .node circle{fill:var(--node)!important;stroke:var(--node)!important;stroke-width:2px!important}
.kit-drawn .node rect{rx:13px;ry:13px}
.kit-drawn .node .nodeLabel,.kit-drawn .node .nodeLabel p,.kit-drawn .cluster .nodeLabel,.kit-drawn .cluster .nodeLabel p{color:var(--ink)!important}
.kit-drawn .node.new rect,.kit-drawn .node.new polygon,.kit-drawn .node.new path,.kit-drawn .node.new circle{fill:var(--k)!important;stroke:var(--k)!important}
.kit-drawn .node.new .nodeLabel,.kit-drawn .node.new .nodeLabel p{color:var(--on-k)!important}
.kit-drawn .node.changed rect,.kit-drawn .node.changed polygon,.kit-drawn .node.changed path,.kit-drawn .node.changed circle{fill:var(--k-node)!important;stroke:var(--k)!important}
.kit-drawn .node.stop rect,.kit-drawn .node.stop polygon,.kit-drawn .node.stop path,.kit-drawn .node.stop circle{fill:var(--node-stop)!important;stroke:var(--warning)!important}
.kit-drawn .node.removed rect,.kit-drawn .node.removed polygon,.kit-drawn .node.removed path,.kit-drawn .node.removed circle{fill:var(--graph-ground)!important;stroke:var(--critical)!important;stroke-dasharray:7 5!important}
.kit-drawn .cluster rect{fill:var(--band)!important;stroke:var(--line)!important;rx:16px;ry:16px}
.kit-drawn .flowchart-link,.kit-drawn .edgePath path,.kit-drawn .edgePaths path,.kit-drawn .relationshipLine{stroke:var(--node-line)!important;stroke-width:2px!important;fill:none!important}
.kit-drawn .flowchart marker path,.kit-drawn .marker.flowchart-pointEnd path,.kit-drawn .marker.flowchart-pointStart path,.kit-drawn [id*="flowchart"] .arrowMarkerPath{fill:var(--node-line)!important;stroke:var(--node-line)!important}
.kit-drawn .edgeLabel,.kit-drawn .edgeLabel p,.kit-drawn .edgeLabel span,.kit-drawn .labelBkg{background:var(--graph-ground)!important;color:var(--ink-2)!important}
.kit-drawn foreignObject{overflow:visible}
.kit-drawn .edgeLabel p{margin:0 -5px;padding:1px 5px!important;border-radius:7px}
.kit-drawn .marker.er circle,.kit-drawn .marker.onlyOne path,.kit-drawn .marker[class*="More"] circle,.kit-drawn .marker[class*="zero"] circle{fill:var(--graph-ground)!important;stroke:var(--node-line)!important}
.kit-drawn .edgeLabel rect{fill:var(--graph-ground)!important;opacity:1!important}
.kit-drawn .actor{fill:var(--node)!important;stroke:var(--node)!important}
.kit-drawn rect.actor{rx:13px;ry:13px}
.kit-drawn text.actor,.kit-drawn text.actor tspan{fill:var(--ink)!important;font:600 16px Inter,system-ui,sans-serif!important;stroke:none!important}
.kit-drawn .actor-man line,.kit-drawn .actor-man circle{stroke:var(--k)!important;stroke-width:2.4px!important;fill:none!important}
.kit-drawn .actor-line{stroke:var(--node-line)!important;stroke-width:1.5px!important;stroke-dasharray:3 6;opacity:.75}
.kit-drawn .messageText{fill:var(--ink)!important;font:500 15.5px Inter,system-ui,sans-serif!important;stroke:none!important}
.kit-drawn .messageLine0,.kit-drawn .messageLine1{stroke:var(--k)!important;stroke-width:2px!important}
.kit-drawn .messageLine1{stroke:var(--node-line)!important;stroke-dasharray:5 5!important}
.points{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:24px 30px;margin-top:30px;counter-reset:n}
.points>li{position:relative;padding-left:42px;min-height:30px;font-size:15.5px;line-height:1.5;color:var(--ink-2)}
.points>li::before{counter-increment:n;content:counter(n);position:absolute;left:0;top:-2px;width:30px;height:30px;border-radius:50%;background:var(--k-soft);color:var(--k);text-align:center;line-height:30px;font-weight:700;font-size:15px}
.points b{color:var(--ink);font-weight:600}

.repos{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:36px 44px;margin-top:30px}
.repos h4+p{font-size:14.5px;color:var(--muted)}
.changes{list-style:none;margin-top:16px;display:grid;gap:13px}
.changes>li{position:relative;padding-left:35px;min-height:24px;font-size:15.5px;line-height:1.5;color:var(--ink-2)}
.changes>li::before,.changes>li::after{content:"";position:absolute;left:0;top:0;width:24px;height:24px;border-radius:7px}
.changes>li::before{background:var(--tone)}
.changes .new::before{background:var(--k)}.changes .new::after{background:var(--on-k);${mask('plus', '15px')}}
.changes .changed::before{background:var(--k-soft)}.changes .changed::after{background:var(--k);${mask('pen', '14px')}}
.changes .removed::before{box-sizing:border-box;background:none;border:2px dashed var(--critical)}.changes .removed::after{background:var(--critical);${mask('minus', '14px')}}
.changes b{color:var(--ink);font-weight:600}
.changes .tag{margin-top:6px}

.prs{display:grid;gap:44px;margin-top:26px}
.pr{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:44px;align-items:start}
.pr>:only-child{grid-column:1/-1}
.pr h4{font-size:21px;line-height:1.3;letter-spacing:-.016em}
.pr .from{font-size:14.5px;color:var(--muted);margin-bottom:6px}
.pr .from a{font-weight:600;margin-right:6px}
.size{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;font-size:14.5px;color:var(--ink-2);margin-top:10px}
.size progress{appearance:none;-webkit-appearance:none;width:190px;max-width:100%;height:8px;border:0;border-radius:99px;overflow:hidden;background:var(--k-soft)}
.size progress::-webkit-progress-bar{background:var(--k-soft)}
.size progress::-webkit-progress-value{background:var(--k)}
.size progress::-moz-progress-bar{background:var(--k)}

pre:not(.mermaid){position:relative;border-radius:14px;background:var(--tone);font:13.5px/1.65 ${MONO};color:var(--ink-2);overflow-wrap:normal}
.kit-lines{padding:16px 18px;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;white-space:pre}
.kit-lines:not(:last-child){margin-right:52px}
pre code{overflow-wrap:normal}
pre code{font:inherit;background:none;color:inherit;padding:0;border-radius:0}
pre ins{text-decoration:none;color:var(--good)}pre del{text-decoration:none;color:var(--critical)}pre small{color:var(--muted)}
.kit-copy{position:absolute;top:9px;right:9px;width:34px;height:34px;padding:0;border:0;border-radius:9px;background:var(--raise);color:var(--ink-2);cursor:pointer}
.kit-copy::after{content:"";position:absolute;inset:0;background:currentColor;${mask('copy', '17px')}}
.kit-copy:hover{color:var(--ink)}
.kit-copy[data-said="yes"]{color:var(--good)}.kit-copy[data-said="yes"]::after{${mask('yes', '17px')}}
.kit-copy[data-said="no"]{color:var(--critical)}.kit-copy[data-said="no"]::after{${mask('no', '17px')}}

.steps{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:28px 16px;margin-top:32px;overflow:hidden}
.steps>li{position:relative;padding-top:56px}
.steps>li::before,.steps>li::after{content:"";position:absolute;left:0;top:0;width:44px;height:44px;border-radius:50%}
.steps>li::before{box-shadow:inset 0 0 0 2px var(--dash)}
.steps>li::after{background:var(--ink-2);${mask('agent', '20px')}}
.steps .you::before{background:var(--fill);box-shadow:none}
.steps .you::after{background:var(--on-fill);${mask('person', '20px')}}
.steps small{display:block;font-size:13.5px;font-weight:600;color:var(--muted)}
.steps .you small{color:var(--warning)}
.steps b{display:block;font-size:15.5px;line-height:1.35;font-weight:600;letter-spacing:-.008em;margin-top:2px}
.steps p{font-size:14px;line-height:1.45;color:var(--muted);margin-top:4px}

.todo{list-style:none;display:grid;gap:18px;margin-top:26px;counter-reset:n}
.todo>li{position:relative;padding-left:64px;min-height:44px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,430px);gap:18px;align-items:start}
.todo>li>:only-child{grid-column:1/-1}
.todo>li::before{counter-increment:n;content:counter(n);position:absolute;left:0;top:0;width:44px;height:44px;border-radius:50%;background:var(--fill);color:var(--on-fill);text-align:center;line-height:44px;font-size:18px;font-weight:700}
.todo h3{font-size:18px;padding-top:2px}
.todo p{font-size:15.5px;color:var(--ink-2);line-height:1.5;margin-top:2px}
.btn{justify-self:start;min-height:44px;padding:0 20px;border-radius:12px;display:inline-flex;align-items:center;gap:9px;font-size:16px;font-weight:600;background:var(--tone);color:var(--ink);text-decoration:none}
.btn::before{content:"";width:18px;height:18px;background:currentColor;${mask('out', '18px')}}

.own{border-radius:22px;background:var(--warning-soft);padding:26px 30px 28px}
.own ul{list-style:none;display:grid;gap:14px;margin-top:14px}
.own li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 22px;align-items:center}
.own b{font-size:19px;font-weight:700;letter-spacing:-.016em;line-height:1.35}
.own p{font-size:16px;color:var(--ink-2);line-height:1.5;grid-row:2}
.own em{font-style:normal;font-size:15px;font-weight:600;background:var(--fill);color:var(--on-fill);border-radius:99px;padding:5px 16px;grid-row:1/3;grid-column:2}

.sum{font-size:17px;color:var(--ink-2);margin-top:8px}
.diffs{display:grid;gap:8px;margin-top:20px}
.diffs details{border-radius:16px;background:var(--band)}
summary{cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
.diffs summary{position:relative;padding:18px 58px 18px 22px;border-radius:16px;font-size:17px;line-height:1.45;font-weight:500}
.diffs summary::after{content:"";position:absolute;right:22px;top:21px;width:18px;height:18px;background:var(--muted);${mask('open', '18px')};transition:transform .16s ease}
.diffs [open]>summary::after{transform:rotate(90deg)}
.sides{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:26px;padding:0 22px 20px}
.sides>*{font-size:15.5px;line-height:1.5;color:var(--ink-2)}
.sides small{display:block;font-size:13.5px;color:var(--muted)}

.folds{display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start}
*+.folds{margin-top:44px}
.fold{max-width:100%}
.fold[open]{flex:1 0 100%}
.fold>summary{display:inline-flex;align-items:center;gap:10px;padding:11px 18px;border-radius:12px;background:var(--band);font-size:15px;font-weight:500;line-height:1.5}
.fold>summary::before{content:"";flex:none;width:16px;height:16px;background:currentColor;${mask('open', '16px')};transition:transform .16s ease}
.fold[open]>summary::before{transform:rotate(90deg)}
.fold>summary small{color:var(--muted);font-weight:400}
.fold>:not(summary){margin:14px 2px 20px}

.rows{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:0 64px 8px}
.rows>h2{font-size:22px;margin:8px 0 6px}
.row{border-radius:14px}
.row:not(.hood){background:var(--panel)}
.row>summary{display:flex;align-items:center;gap:12px;min-height:52px;padding:12px 20px 12px 18px;border-radius:14px;font-size:16px;font-weight:600;line-height:1.4}
.row>summary::before{content:"";flex:none;width:18px;height:18px;background:var(--accent);${mask('open', '18px')};transition:transform .16s ease}
.row[open]>summary::before{transform:rotate(90deg)}
.row>summary small{flex:none;max-width:45%;margin-left:auto;text-align:right;font-size:15px;font-weight:400;color:var(--muted)}
.row>summary:focus-visible{outline-offset:-2px;border-radius:14px}
.row>:not(summary){margin:4px 22px 24px 48px}
.row h2{font-size:22px}
.row [data-bit]+[data-bit]{margin-top:36px}
.row :is(.cards,.picks,.points,.repos,.prs,.steps,.todo){margin-top:20px}
.row .graph{margin:20px 0 0}
.row.hood{padding:0}
.row.hood h2{font-size:22px}
.row.hood>summary::before{background:var(--k)}

.kit-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 20px}
.kit-tab{min-height:44px;padding:8px 16px;border:0;border-radius:11px;background:var(--tone);color:var(--ink);font:inherit;font-size:15px;font-weight:600;line-height:1.3;cursor:pointer}
.kit-tab[aria-selected="true"]{background:var(--k);color:var(--on-k)}
.tabs>[data-tab]+[data-tab]{margin-top:36px}
.tabs>[data-tab]::before{content:attr(data-tab);display:block;margin-bottom:14px;font-size:19px;font-weight:600;line-height:1.35}
.tabs>.kit-tabs~[data-tab]{margin-top:0}
.tabs>.kit-tabs~[data-tab]::before{content:none}

.text{font-size:16px;line-height:1.6;color:var(--ink-2)}
.text>*+*{margin-top:12px}
.text h3,.text h4{color:var(--ink);margin-top:22px}
.text ul,.text ol{padding-left:22px}
.text li+li{margin-top:5px}
.text b{color:var(--ink);font-weight:600}
.scroll{overflow-x:auto}
table{border-collapse:collapse;font-size:15px;line-height:1.5;color:var(--ink-2)}
th,td{text-align:left;vertical-align:top;padding:9px 22px 9px 0;border-bottom:1px solid var(--line)}
th{font-weight:600;color:var(--muted);font-size:14px}

.shot+.shot{margin-top:32px}
.shot figcaption{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin-bottom:10px;font-size:15px;line-height:1.5;color:var(--muted)}
.shot figcaption b{color:var(--ink);font-weight:600}
.shot .frame{position:relative;display:inline-block;max-width:100%;vertical-align:top}
.shot :is(img,video){display:block;max-width:100%;height:auto;border:1px solid var(--line);border-radius:10px;background:var(--raise)}
.shot.changed :is(img,video){outline:2px solid var(--accent);outline-offset:-2px}
.shot .box,.shot .pointer{position:absolute;pointer-events:none}
.shot .box{border:2px solid var(--accent);border-radius:4px;box-shadow:0 0 0 2px var(--bg)}
.shot .pointer{height:10px;margin-top:-5px;background:var(--accent)}
.shot .right{clip-path:polygon(0 50%,35% 0,35% 40%,100% 40%,100% 60%,35% 60%,35% 100%)}
.shot .left{clip-path:polygon(100% 50%,65% 0,65% 40%,0 40%,0 60%,65% 60%,65% 100%)}
.shot .note{margin-top:10px;font-size:14px;line-height:1.5;color:var(--muted)}

html[data-kit-show]{overflow-y:auto!important}
html[data-kit-show]{--zoom:1}
html[data-kit-show] body{zoom:var(--zoom);min-height:calc(100vh / var(--zoom));display:grid;grid-template-columns:minmax(0,1fr);align-content:center}
html[data-kit-show]:is([data-more="after"],[data-more="both"]) .kit-cur::after{content:"";position:fixed;left:0;right:0;bottom:0;height:64px;background:linear-gradient(transparent,var(--bg));pointer-events:none}
html[data-kit-show] .kit-in>:not(.kit-in):not(.kit-cur){display:none!important}
html[data-kit-show] .kit-cur [data-own],html[data-kit-show]:not([data-kit-hood]) .kit-cur [data-hood]{display:none!important}
html[data-kit-show] .kit-in{padding-top:28px;padding-bottom:28px}html[data-kit-show] body.kit-in{padding:0}
html[data-kit-show] :is(.rows,.tabs,[data-tab]).kit-in{padding-top:0;padding-bottom:0}
html[data-kit-show] .rows.kit-in{padding-left:0;padding-right:0}
html[data-kit-show] .row:is(.kit-in,.kit-cur){padding:28px 64px;border-radius:0}
html[data-kit-show] .row:not(.hood){background:none}
html[data-kit-show] .row>:not(summary){margin:0}
html[data-kit-show] .kit-cur{margin:0!important}
html[data-kit-show] .story{grid-template-columns:minmax(0,1fr)}
html[data-kit-show] .story .kit-cur{max-width:66ch;margin:0 auto!important}
html[data-kit-show] .story .kit-cur h2{font-size:38px;margin-bottom:20px}
html[data-kit-show] .story .kit-cur p{font-size:23px}
html[data-kit-show] .story .kit-cur .decided>li{font-size:21px}
html[data-kit-show] .hood{min-height:calc(100vh / var(--zoom));display:grid;grid-template-columns:minmax(0,1fr);align-content:center}
html[data-kit-show] .kit-cur>h3:first-child,html[data-kit-show] .row .kit-cur h2{font-size:34px}
html[data-kit-show] .kit-cur .cards h3{font-size:20px}
html[data-kit-show] .kit-cur .cards p.result{font-size:17px}
@media (min-width:720px){
html[data-kit-show] .kit-cur .lead{font-size:23px}
html[data-kit-show] .kit-cur :is(.sub,.sum,.picks>li,.points>li,.changes>li,.cards p:not(.proof),.turn p,.verdicts p,.sides>*){font-size:18.5px}
}
@media (min-width:1600px){html[data-kit-show]{--zoom:1.3}}
@media (min-width:2300px){html[data-kit-show]{--zoom:1.7}}

@media (max-width:1040px){.part,.hero{padding-left:44px;padding-right:44px}.story{padding-left:44px;padding-right:44px;gap:44px}.hood{padding-left:44px;padding-right:44px}.rows{padding-left:44px;padding-right:44px}.graph{margin-left:-20px;margin-right:-20px}.hero{grid-template-columns:minmax(0,1fr) 320px;gap:36px}.cards{gap:24px}h1{font-size:42px}}
@media (max-width:719.98px){
.part{padding:36px 20px}.hero{padding:36px 20px 28px;grid-template-columns:minmax(0,1fr)}.story{padding-left:20px;padding-right:20px;grid-template-columns:minmax(0,1fr)}.hood{padding-left:20px;padding-right:20px}
.rows{padding-left:20px;padding-right:20px}.row>summary{padding-left:14px;padding-right:14px}.row>:not(summary){margin:4px 16px 20px}.kit-tab{padding-left:13px;padding-right:13px}
.graph{margin-left:-8px;margin-right:-8px}h1{font-size:34px}h2{font-size:24px}.hood h2{font-size:28px}.lead{font-size:18px}.verdicts{gap:14px}
.cards,.picks,.points,.repos,.pr,.todo>li,.sides{grid-template-columns:minmax(0,1fr)}
.cards>li{position:relative;padding-left:46px}.cards>li::before{position:absolute;left:0;top:-2px;font-size:34px}
.pr{gap:16px}.todo>li{gap:12px}.sides{gap:12px}.picks{gap:20px}
.steps{grid-template-columns:minmax(0,1fr);gap:20px}.steps>li{padding:0 0 0 60px;min-height:44px}
.own{padding:20px}.own li{grid-template-columns:minmax(0,1fr)}.own p,.own em{grid-row:auto;grid-column:auto}.own em{justify-self:start;margin-top:8px}
html[data-kit-show] .row:is(.kit-in,.kit-cur){padding-left:20px;padding-right:20px}html[data-kit-show] :is(.story,.row) .kit-cur h2{font-size:28px}html[data-kit-show] .story .kit-cur p{font-size:19px}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

/** How close a flow graph is laid out: `roomy` where it fits at full size, `tight` where it has
 * to be brought into the room across. A label never breaks inside a word: the node holding a
 * longer one is wider. */
export const GRAPH_SPACING = {
  roomy: { nodeSpacing: 28, rankSpacing: 26, wrappingWidth: 150, padding: 12 },
  tight: { nodeSpacing: 22, rankSpacing: 18, wrappingWidth: 92, padding: 8 },
};

const K = { go: 'go', landing: 'land' };
const accentOf = page => `--k:var(--${K[page]});--on-k:var(--on-${K[page]});--k-soft:var(--${K[page]}-soft);--k-node:var(--${K[page]}-node)`;
const glyphsOf = page => Object.entries({ ...GLYPHS, page: GLYPHS[page] }).map(([name, url]) => `--i-${name}:${url}`).join(';');

/** The style a stage of a round named `page` is given. A frame's media query follows the
 * board's own theme (the frame inherits its `color-scheme`), so the first paint is right
 * before any message; the `data-theme` the board then sends says the same. */
export function kitStyle(page) {
  const { light, dark } = kitPalettes;
  const accent = accentOf(page), glyphs = glyphsOf(page);
  return `<style data-kit>:root{color-scheme:light;${tokens(light)};${glyphs}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;${tokens(dark)}}}
:root[data-theme="dark"]{color-scheme:dark;${tokens(dark)}}
:root,.hood{${accent}}${KIT_CSS}</style>`;
}

/** How a graph of a kit page is drawn, for a stage (kitClient) and for a saved round
 * (src/ui.mjs) alike, `spacing` being GRAPH_SPACING. `ways` is the ways to try in order,
 * each `{ name, dir, space, whole }`, `whole` one taken only at its full size; the last is
 * taken where none fits, and scrolls. `turned` is the source laid out one of those ways, and
 * `config` the library's settings, given what reads one of the page's colours by name. The
 * letters of a label are among them and in no page's rules: the library sizes each box by its
 * words outside the page's own box, so set anywhere else they are measured as other letters.
 * `faces` answers once those letters are loaded, which measuring waits for. */
export function graphDrawing(spacing) {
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
}

/** The kit's half of a stage's script, called once by src/render.mjs's stageAgentScript
 * with the stage's own `marked` (the elements naming an attribute, the order
 * its `parts` report lists them in), `path` (src/anchor.mjs's `buildSteps` and `resolveSteps`, as `build` and `resolve`), `watchEdges` (src/fading-edges.mjs), `how`, graphDrawing's answer, `drew()`, called as a graph
 * is drawn anew or something opens, and `say(message)`, to the board. It adds a copy button
 * to every code block and the tabs over every `tabs` element, draws every diagram, and answers what the agent script asks: `node`
 * and `text`, an element as
 * the page was sent, which is what a comment's path and words are made of; `steps` and `at`,
 * the path of an element in the page as sent and the element of one; `graph`, for a
 * graph's own `pre`, the words of the node that was clicked, and null for any other element;
 * `reveal`, everything an element is or sits in opened, a closed row and a tab alike;
 * `standing`, what stands on the page for an element that is not shown;
 * `take`, a message from the board.
 *
 * What it adds is added last inside a `pre`, so no element of the page's own moves, and
 * is known by identity (`added`), never by a mark a page could carry too. Two things move the
 * page's own: the lines of a code block go into a box that scrolls (`lines`, by its `pre`), and
 * the row of tabs stands first in its `tabs` element, where the Tab key meets it before its
 * panel. Every path is read and followed as if neither were there.
 *
 * What the reader opens is said to the board by place (`rows`), which hands it to the page a push
 * puts here instead. Show opens what its step sits in and leaves it as it was.
 *
 * A diagram is drawn at 720px of page width and over left to right, under it top to
 * bottom. Text never draws under 12px. A flow graph that has no room across at full size is
 * drawn across again with narrower labels and gaps, shrunk to 12px at most; then a wide
 * page tries top to bottom, then the picture alone scrolls. Its spacing is closer than the
 * library's own, by a directive in its source, the one setting that reaches the library
 * whichever side draws it. The first drawing waits for
 * Inter, a label measured in another font being the wrong size, but not for long. */
export function kitClient(marked, how, path, watchEdges, drew, say) {
  var root = document.documentElement;
  var added = new WeakSet();
  var lines = new Map();
  var sources = new Map();
  var tabbed = new Map();
  var stood = [];
  var WAIT_MS = 500;
  var drawing = Promise.resolve(), pass = 0, seq = 0, inked = '', look = 0, began = false;

  function linesOver(el) {
    for (var n = el; n; n = n.parentElement) if (n.parentElement && lines.get(n.parentElement) === n) return n;
    return null;
  }
  function steps(el) {
    var box = linesOver(el);
    var out = box ? path.build(document.body, box.parentElement).concat(path.build(box, el)) : path.build(document.body, el);
    for (var up = out && el.parentElement; up; up = up.parentElement) if (tabbed.has(up)) out[path.build(document.body, up).length] -= 1;
    return out;
  }
  function at(sent) {
    var steps = sent.slice();
    for (var i = 1; i < steps.length; i++) {
      var on = path.resolve(document.body, steps.slice(0, i)), box = lines.get(on);
      if (box) return path.resolve(box, steps.slice(i));
      if (tabbed.has(on)) steps[i] += 1;
    }
    return path.resolve(document.body, steps);
  }
  function node(el) {
    var out = el && el === linesOver(el) ? el.parentElement : el;
    for (var n = el; n && n !== document.body; n = n.parentElement) if (added.has(n)) out = n.parentElement;
    return out;
  }
  /** The words of the graph node `hit` stands in: its first label, or '' off every node. */
  function nodeText(hit) {
    var n = hit && hit.closest ? hit.closest('.node, .actor, text.actor') : null;
    if (!n || !n.closest('.kit-drawn')) return '';
    var group = n.closest('.node') ? n : n.parentElement;
    var label = group.querySelector('.nodeLabel, text') || group;
    return String(label.innerText || label.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function text(n) {
    if (!n || added.has(n)) return '';
    if (sources.has(n)) return sources.get(n);
    if (n.nodeType !== 1) return n.nodeType === 3 ? n.textContent : '';
    return [].map.call(n.childNodes, text).join('');
  }
  /** The text of `n` the reader can see: a command holding more than that is not one they chose. */
  function seenText(n) {
    if (added.has(n)) return '';
    if (n.nodeType === 1) return [].map.call(n.childNodes, seenText).join('');
    var on = n.nodeType === 3 && n.parentElement;
    return on && (!on.checkVisibility || on.checkVisibility({ opacityProperty: true, visibilityProperty: true })) ? n.textContent : '';
  }

  function copy(value) {
    var done = false;
    var back = document.activeElement;
    var box = document.createElement('textarea');
    box.value = value;
    box.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    function put(ev) {
      ev.stopImmediatePropagation();
      ev.preventDefault();
      ev.clipboardData.setData('text/plain', value);
      done = true;
    }
    added.add(box);
    document.body.appendChild(box);
    document.addEventListener('copy', put, true);
    try { box.select(); document.execCommand('copy'); } catch (e) { done = false; }
    document.removeEventListener('copy', put, true);
    box.remove();
    if (back && back.focus) back.focus({ preventScroll: true });
    return done;
  }
  function addCopy(pre) {
    var button = document.createElement('button');
    var timer = null;
    function say(said, label) {
      if (said) button.setAttribute('data-said', said); else button.removeAttribute('data-said');
      button.setAttribute('aria-label', label);
      button.title = label;
    }
    button.type = 'button';
    button.className = 'kit-copy';
    say('', 'Copy');
    button.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (copy(seenText(pre))) say('yes', 'Copied'); else say('no', 'Could not copy');
      clearTimeout(timer);
      timer = setTimeout(function () { say('', 'Copy'); }, 1600);
    });
    added.add(button);
    pre.appendChild(button);
  }

  function engine() {
    var m = window.mermaid;
    return m && typeof m.render === 'function' && typeof m.initialize === 'function' ? m : null;
  }
  function config(g) {
    var css = getComputedStyle(g.pre);
    return how.config(function (name) { return css.getPropertyValue(name).trim(); });
  }

  var graphs = [].map.call(document.querySelectorAll('pre.mermaid'), function (pre) {
    var g = { pre: pre, source: pre.textContent, svgs: {}, box: null, shown: '' };
    sources.set(pre, g.source);
    pre.setAttribute('data-processed', 'true');
    return g;
  });

  function put(g, svg, key) {
    if (!g.box) {
      g.box = document.createElement('div');
      g.box.className = 'kit-drawn';
      added.add(g.box);
      // A first try can fail and a later one succeed: the source's box goes with the source.
      g.pre.removeAttribute('data-raw');
      g.pre.textContent = '';
      g.pre.appendChild(g.box);
      g.pre.setAttribute('data-drawn', '');
      g.look = watchEdges(g.box);
    }
    if (g.shown !== key) { g.box.innerHTML = svg; g.shown = key; drew(); }
  }
  /** Sizes the picture to its room, and says whether it fits: at its full size where `whole`
   * asks for that, else with its text at 12px or more. */
  function fit(g, whole) {
    var svg = g.box.querySelector('svg');
    var view = svg && svg.viewBox && svg.viewBox.baseVal;
    var room = g.box.clientWidth;
    if (!view || !(view.width > 0) || !(room > 0)) return true;
    var least = 16;
    [].forEach.call(svg.querySelectorAll('text, tspan, .nodeLabel, .edgeLabel p'), function (t) {
      if (!t.textContent.trim()) return;
      var size = parseFloat(getComputedStyle(t).fontSize);
      if (size > 0) least = Math.min(least, size);
    });
    // In Show a graph fills the width, unless that makes it taller than the screen.
    var most = root.hasAttribute('data-kit-show') ? Math.max(1, Math.min(1.5, window.innerHeight * 0.6 / view.height)) : 1;
    var scale = Math.min(most, room / view.width);
    var fits = scale >= how.LEAST_TEXT / least;
    if (whole && scale < 1) return false;
    if (!fits) scale = how.LEAST_TEXT / least;
    svg.style.width = view.width * scale + 'px';
    svg.style.height = view.height * scale + 'px';
    if (fits) g.box.removeAttribute('tabindex'); else g.box.setAttribute('tabindex', '0');
    g.look();
    return fits;
  }
  async function draw(g, mine) {
    g.waits = !(g.pre.clientWidth > 0);
    if (g.waits) return;
    var ways = how.ways(g.source, root.clientWidth < how.NARROW);
    for (var i = 0; i < ways.length; i++) {
      var way = ways[i];
      // A resize asks for a new pass, and drawing alone causes one where scrollbars take room
      // (the engine measures in the page): what was drawn is kept for the next, or none ends.
      var drawn = g.svgs;
      if (!drawn[way.name]) {
        engine().initialize(config(g));
        var out = await engine().render('kit-graph-' + (++seq), how.turned(g.source, way));
        drawn[way.name] = out.svg;
        if (mine !== pass) return;
      }
      put(g, g.svgs[way.name], way.name + ' ' + look);
      if (fit(g, way.whole)) return;
    }
  }
  function fail(g) {
    if (g.box || g.pre.hasAttribute('data-raw')) return;
    g.pre.setAttribute('data-raw', '');
    addCopy(g.pre);
  }
  function inkNow() { return typeof getComputedStyle === 'function' ? getComputedStyle(root).getPropertyValue('--ink') : ''; }
  function redraw(fresh) {
    if (!graphs.length || !began) return;
    var mine = ++pass;
    if (fresh) {
      inked = inkNow();
      look++;
      graphs.forEach(function (g) { g.svgs = {}; });
    }
    graphs.forEach(function (g) {
      drawing = drawing.then(function () {
        if (mine !== pass) return null;
        return engine() ? draw(g, mine) : fail(g);
      }).catch(function () { fail(g); });
    });
  }
  function begin() { began = true; redraw(true); }

  var asked = false;
  function again() {
    if (asked || !graphs.length || typeof requestAnimationFrame !== 'function') return;
    asked = true;
    requestAnimationFrame(function () { asked = false; redraw(false); });
  }

  function pick(t, i) {
    t.at = i;
    t.panels.forEach(function (panel, n) {
      panel.hidden = n !== i;
      t.buttons[n].setAttribute('aria-selected', n === i ? 'true' : 'false');
      t.buttons[n].setAttribute('tabindex', n === i ? '0' : '-1');
    });
  }
  function addTabs(host, nth) {
    var panels = [].filter.call(host.children, function (el) { return (el.getAttribute('data-tab') || '').trim(); });
    if (panels.length < 2) return;
    var list = document.createElement('div'), part = host.closest('[data-part]');
    var t = { panels: panels, buttons: [], at: 0 };
    list.className = 'kit-tabs';
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', (part && part.getAttribute('data-part').trim()) || 'Parts');
    panels.forEach(function (panel, i) {
      var button = document.createElement('button');
      if (!panel.id) panel.id = 'kit-panel-' + nth + '-' + i;
      button.type = 'button';
      button.className = 'kit-tab';
      button.id = 'kit-tab-' + nth + '-' + i;
      button.textContent = panel.getAttribute('data-tab').trim();
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', panel.id);
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', button.id);
      panel.setAttribute('tabindex', '0');
      button.addEventListener('click', function (ev) { ev.stopPropagation(); turn(t, i); });
      t.buttons.push(button);
      list.appendChild(button);
    });
    list.addEventListener('keydown', function (ev) {
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
      var last = panels.length - 1;
      var to = ev.key === 'ArrowRight' ? (t.at === last ? 0 : t.at + 1) : ev.key === 'ArrowLeft' ? (t.at === 0 ? last : t.at - 1)
        : ev.key === 'Home' ? 0 : ev.key === 'End' ? last : -1;
      if (to === -1) return;
      ev.preventDefault();
      turn(t, to);
      t.buttons[to].focus();
    });
    added.add(list);
    host.insertBefore(list, host.childNodes[0]);
    tabbed.set(host, t);
    pick(t, 0);
  }
  function turn(t, i) {
    pick(t, i);
    opened();
  }

  var rows = [].slice.call(document.querySelectorAll('details.row'));
  function picked(panel) {
    var t = tabbed.get(panel.parentElement);
    return !!t && t.panels[t.at] === panel;
  }
  function places(els, on) {
    return els.map(function (el, i) { return on(el) ? i : -1; }).filter(function (i) { return i !== -1; });
  }
  function opened() {
    again();
    drew();
    if (!root.hasAttribute('data-kit-show')) say({ type: 'rows', open: places(rows, function (row) { return row.open; }), tabs: places(marked('data-tab'), picked) });
  }
  function openAgain(open, tabs) {
    rows.forEach(function (row, i) { row.open = open.indexOf(i) !== -1; });
    marked('data-tab').forEach(function (panel, i) {
      var t = tabbed.get(panel.parentElement);
      if (t && tabs.indexOf(i) !== -1) pick(t, t.panels.indexOf(panel));
    });
  }

  function openOne(el) {
    var t = tabbed.get(el.parentElement), i = t ? t.panels.indexOf(el) : -1;
    if (i !== -1 && i !== t.at) {
      var was = t.at;
      pick(t, i);
      return function () { pick(t, was); };
    }
    if (el.tagName !== 'DETAILS' || el.open) return null;
    el.open = true;
    return function () { el.open = false; };
  }
  /** Opens what `el` is or sits in, and answers what closes each again. */
  function reveal(el) {
    var undo = [];
    for (var up = el; up && up !== root; up = up.parentElement) undo.push(openOne(up));
    undo = undo.filter(Boolean);
    if (undo.length) opened();
    return undo;
  }
  function standing(el) {
    var out = el;
    for (var n = el; n && n.parentElement; n = n.parentElement) {
      var up = n.parentElement, t = tabbed.get(up), i = t ? t.panels.indexOf(n) : -1;
      if (i !== -1 && i !== t.at) out = t.buttons[i];
      if (up.tagName === 'DETAILS' && !up.open && n.tagName !== 'SUMMARY') out = up.querySelector('summary') || up;
    }
    return out;
  }

  function show(step, hood) {
    stood.forEach(function (undo) { undo(); });
    stood = [];
    ['kit-in', 'kit-cur'].forEach(function (c) {
      [].slice.call(document.querySelectorAll('.' + c)).forEach(function (el) { el.classList.remove(c); });
    });
    var el = typeof step === 'number' ? marked('data-bit')[step] : null;
    if (!el || el.closest('[data-own]')) {
      root.removeAttribute('data-kit-show');
      root.removeAttribute('data-kit-hood');
    } else {
      root.setAttribute('data-kit-show', '');
      if (hood) root.setAttribute('data-kit-hood', ''); else root.removeAttribute('data-kit-hood');
      stood = reveal(el);
      el.classList.add('kit-cur');
      for (var p = el.parentElement; p && p !== root; p = p.parentElement) p.classList.add('kit-in');
      window.scrollTo(0, 0);
    }
    redraw(false);
  }

  function wear(faces) {
    var style = document.createElement('style');
    style.textContent = faces;
    document.head.appendChild(style);
    if (!document.fonts || !document.fonts.load) return;
    Promise.all([400, 500, 600, 700].map(function (w) { return document.fonts.load(w + ' 16px Inter'); })).then(begin, begin);
  }

  function take(data) {
    if (data.type === 'mode') {
      if (began && inked !== inkNow()) redraw(true);
    }
    if (data.type === 'kit' && typeof data.faces === 'string') wear(data.faces);
    if (data.type === 'rows' && Array.isArray(data.open) && Array.isArray(data.tabs)) openAgain(data.open, data.tabs);
    if (data.type === 'show' && (data.step === null || Number.isInteger(data.step))) show(data.step, data.hood === true);
  }

  [].forEach.call(document.querySelectorAll('pre'), function (pre) {
    if (sources.has(pre)) return;
    var box = document.createElement('div');
    box.className = 'kit-lines';
    [].slice.call(pre.childNodes).forEach(function (n) { box.insertBefore(n, null); });
    pre.insertBefore(box, null);
    lines.set(pre, box);
    watchEdges(box);
    addCopy(pre);
  });
  [].forEach.call(document.querySelectorAll('.tabs'), addTabs);
  document.addEventListener('toggle', opened, true);
  watchEdges(root, true);
  if (graphs.length) {
    if (engine()) engine().initialize({ startOnLoad: false });
    setTimeout(function () { if (!began) begin(); }, WAIT_MS);
    window.addEventListener('resize', again);
    if (typeof ResizeObserver === 'function') {
      var widths = new ResizeObserver(function () { if (graphs.some(function (g) { return g.waits && g.pre.clientWidth > 0; })) again(); });
      graphs.forEach(function (g) { widths.observe(g.pre); });
    }
  }

  return { node: node, text: text, steps: steps, at: at, take: take, reveal: reveal, standing: standing, graph: function (el, hit) { return sources.has(el) ? nodeText(hit) : null; } };
}

// --- a named round saved as a file (src/round-export.mjs) ---
//
// The file has no script, so what kitClient does is done before it is written: each graph is
// in the file drawn every way it may be, and rules show the one its room takes. A stage's page
// stands in a tree of its own inside the file (`kitPage`), where nothing is `html`, `body` or a
// window of its own, so the kit's rules are written over to the element that holds it.

const FILE_CSS = KIT_CSS
  .replace(/html:not\(\[data-kit-show\]\) /g, '')
  .replace(/html\[data-kit-show\][^{}]*\{[^{}]*\}/g, '')
  .replace(/@media \(min-width:[^)]*\)\{\s*\}/g, '')
  .replace(/^html\{[^{}]*\}/m, '')
  .replace(/^body\{/m, '.kit-body{')
  .replaceAll('@media (max-width:', '@container kit-page (max-width:');

/** What kitFileStyle puts together: `rules`, `pages` (each page's accent and glyphs) and
 * `colours` per theme, all the text of declarations or rules. */
export const kitFile = {
  rules: `${FILE_CSS}
.kit-body{container:kit-page/inline-size}
.kit-room{container:kit-room/inline-size}
.kit-way{display:none}
@media print{.kit-lines{overflow:visible;white-space:pre-wrap;overflow-wrap:anywhere}}
.kit-way svg{width:min(100%,var(--w))!important;min-width:calc(var(--w)*var(--least));height:auto!important}
.kit-paper{display:none}
@media print{.kit-screen{display:none}.kit-paper{display:block}details::details-content{display:block;content-visibility:visible;height:auto}
.graph,.cards>li,.picks>li,.points>li,.changes>li,.pr,.steps>li,.todo>li,.own,.diffs details,.shot,tr{break-inside:avoid}.shot :is(img,video){width:auto;max-height:820px}h2,h3,h4{break-after:avoid}}`,
  pages: { go: `${glyphsOf('go')};${accentOf('go')}`, landing: `${glyphsOf('landing')};${accentOf('landing')}` },
  hood: { go: accentOf('go'), landing: accentOf('landing') },
  colours: { light: tokens(kitPalettes.light), dark: tokens(kitPalettes.dark) },
};

/** The kit's stylesheet for one stage of a saved round: `file` is kitFile, `theme` the one the
 * round was read in. Paper is always light. */
export function kitFileStyle(file, page, theme) {
  return ':host{display:block;color-scheme:' + theme + ';' + file.colours[theme] + ';' + file.pages[page] + '}'
    + (theme === 'dark' ? '@media print{:host{color-scheme:light;' + file.colours.light + '}}' : '')
    + '.hood{' + file.hood[page] + '}' + file.rules;
}

/** One graph of a saved round. `svgs` is it drawn, by the name of the way; `ways` the ways a
 * wide page tries and `narrow` the one a narrow page takes, all graphDrawing's (`drawing`).
 * The rules choose as kitClient's `draw` does, by the room there is. `name` is the graph's own
 * in its tree; `where` the class of one for the screen or for paper alone, or ''. */
export function graphInFile(name, svgs, ways, narrow, drawing, where) {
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
}

/** Whether a strip's screen is a picture drawn with the kit's own class. Any other is a page
 * with a look of its own, as every picture posted before the kit had one is. */
export function isKitPicture(html) {
  return /<figure\b[^>]*\sclass="(?:[^"]*\s)?shot[\s"]/.test(html || '');
}

/** The keys a stage may send the board, and the only ones the board takes. */
export const STAGE_KEYS = Object.freeze(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape', 't']);
