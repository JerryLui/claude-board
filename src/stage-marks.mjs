// What an html stage names in its own html: its parts, its Show steps, its figures and its
// graphs. The one reader of those names. The store's summaries read it (src/mission-pages.mjs),
// and the page's copy of the board carries it (src/render.mjs's boardForClient), because a
// stage's messages bring no name: the board joins the positions a stage reports to the names
// it stored itself.
//
// `joinStageMarks`, `openRowNames` and `openRowPlaces` are spliced into the page's script by
// `.toString()`, so each names nothing outside itself.

import { attrValue, elementText, figureName, htmlBodyRootFrom, stepsToPath } from './anchor.mjs';

// What was read of a stage's html, by its block's stored `sha`, which names the html: a page
// view asks it of every stage of its board, megabytes to parse. Names and one graph's source are
// held, for more stages than a store has (some 3,000 in 800 boards), then all are let go. Every
// reader is handed the same object, so none writes to it.
const held = { marks: new Map(), headings: new Map(), graphs: new Map() };
const HELD_STAGES = 32768;

function hold(what, sha, names) {
  if (sha) {
    if (held[what].size >= HELD_STAGES) held[what].clear();
    held[what].set(sha, names);
  }
  return names;
}

/** The names in an html block's stage (`marksIn`). A stage parsed for them has its headings
 * read off the same parse. */
export function stageMarks({ html, sha }) {
  const known = held.marks.get(sha);
  if (known) return known;
  if (typeof html !== 'string' || !NAMES_SOMETHING.test(html)) return hold('marks', sha, marksIn([]));
  const body = bodyOf(html);
  hold('headings', sha, headingsIn(body));
  return hold('marks', sha, marksIn(body));
}

/** The headings in an html block's stage (`headingsIn`). */
export function stageHeadings({ html, sha }) {
  const known = held.headings.get(sha);
  if (known) return known;
  return hold('headings', sha, typeof html === 'string' && /<h[1-3]/i.test(html) ? headingsIn(bodyOf(html)) : []);
}

/** The first graph drawn in html block `block`'s stage, `{ name, source }`: the source in its
 * first `mermaid` element, whatever its tag, `name` its figure's (`figureName`) or null. Null
 * for a stage that draws none. */
export function firstGraph(block) {
  if (held.graphs.has(block.sha)) return held.graphs.get(block.sha);
  const { html } = block;
  return hold('graphs', block.sha, typeof html === 'string' && /mermaid/.test(html) ? firstGraphIn(bodyOf(html)) : null);
}

function firstGraphIn(body) {
  const open = body.map(node => ({ node, figure: '' })).reverse();
  while (open.length) {
    const { node, figure: around } = open.pop();
    const figure = node.tag === 'figure' ? figureName(node) : around;
    const source = node.cls?.includes('mermaid') ? elementText(node).trim() : '';
    if (source) return { name: figure || null, source };
    for (let i = node.children.length - 1; i >= 0; i--) open.push({ node: node.children[i], figure });
  }
  return null;
}

/** `html` parsed, its inlined images left out: they are most of a stage's bytes and name
 * nothing. One whose address holds a `<` (an SVG written out in it) stays, so a quote in the
 * text can never take markup with it. */
function bodyOf(html) {
  const kept = [];
  let from = 0;
  for (let at = html.indexOf('="data:'); at !== -1; at = html.indexOf('="data:', at)) {
    const end = html.indexOf('"', at + 2);
    if (end === -1) break;
    if (!html.slice(at, end).includes('<')) {
      kept.push(html.slice(from, at + 2));
      from = end;
    }
    at = end;
  }
  kept.push(html.slice(from));
  return htmlBodyRootFrom(kept.join('')).children;
}

// A stage naming nothing is told apart by a plain search, since one can run to megabytes.
const NAMES_SOMETHING = /data-(?:part|bit|tab)|<figure|mermaid|<details[^>]*\brow\b/i;

/** What a stage's parsed `body` names: `{ parts, steps, figures, graphs, rows, tabs }`, each in
 * document order. A part (`data-part`) and a step (`data-bit`) are `{ name, own, hood }`, the flags whether it sits in a `data-own` or
 * `data-hood` element, itself included; one with an empty name is left out, as the stage's
 * own script leaves it out of the positions. A part has its anchor path too, `ref`, and `shut`,
 * whether it is or sits in something that opens: a `<details>`, or a tab. `rows` are the names of
 * the page's closed rows (`<details class="row">`), by part or else by heading, and `tabs` of its
 * `data-tab` elements. A figure and a graph are `{ ref, name }`: the
 * anchor path and name of each figure that has one, and of each graph outside one, its name
 * empty; and the anchor path of each `<pre class="mermaid">` with its figure's name or
 * 'Graph'. */
function marksIn(body) {
  const marks = { parts: [], steps: [], figures: [], graphs: [], rows: [], tabs: [] };
  const open = body
    .map((node, i) => ({ node, path: [i + 1], own: false, hood: false, shut: false, figure: '' })).reverse();
  while (open.length) {
    const at = open.pop();
    const { node, path } = at;
    const own = at.own || attrValue(node.attrs, 'data-own') !== null;
    const hood = at.hood || attrValue(node.attrs, 'data-hood') !== null;
    const named = attr => (attrValue(node.attrs, attr) || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const part = named('data-part');
    const step = named('data-bit');
    const tab = named('data-tab');
    const shut = at.shut || node.tag === 'details' || !!tab;
    if (part) marks.parts.push({ name: part, own, hood, ref: stepsToPath(path), shut });
    if (step) marks.steps.push({ name: step, own, hood });
    if (node.tag === 'details' && node.cls && node.cls.includes('row')) marks.rows.push(part || summaryText(node));
    if (tab) marks.tabs.push(tab);
    const figure = node.tag === 'figure' ? figureName(node) : at.figure;
    if (figure ? node.tag === 'figure' : node.cls && node.cls.includes('mermaid')) marks.figures.push({ ref: stepsToPath(path), name: figure });
    if (node.tag === 'pre' && node.cls && node.cls.includes('mermaid')) marks.graphs.push({ ref: stepsToPath(path), name: figure || 'Graph' });
    for (let i = node.children.length - 1; i >= 0; i--) open.push({ node: node.children[i], path: [...path, i + 1], own, hood, shut, figure });
  }
  return marks;
}

function summaryText(details) {
  const summary = details.children.find(node => node.tag === 'summary');
  return summary ? elementText(summary).replace(/\s+/g, ' ').trim().slice(0, 120) : '';
}

/** The headings of a stage's parsed `body`, h1 to h3 and in document order: what its parts are
 * called at full size when it marks none itself. As the stage's own script counts them: one with no
 * words is left out, and so is what a browser keeps out of the document. */
function headingsIn(body) {
  const names = [];
  const open = [...body].reverse();
  while (open.length) {
    const node = open.pop();
    if (node.tag === 'template' || node.tag === 'noscript') continue;
    if (/^h[1-3]$/.test(node.tag)) {
      const name = elementText(node).replace(/\s+/g, ' ').trim();
      if (name) names.push(name.slice(0, 120));
    }
    for (let i = node.children.length - 1; i >= 0; i--) open.push(node.children[i]);
  }
  return names;
}

/** A stage's `parts` message joined to the `marks` of its block as stored:
 * `{ parts, steps }`, each mark with its `top` and `height`, or null. A stage is
 * agent-written, so the whole message is dropped unless each list is as long as the stored
 * one and every position a finite number, a height not under zero. Nothing else a message
 * carries is read. Where the block's marks hold `headings`, those joined the same way come
 * with them, or an empty list when they do not match: a page's script may add one. */
export function joinStageMarks(marks, message) {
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
  if (marks.headings) joined.headings = join(marks.headings.map(function (name) { return { name: name, own: false, hood: false }; }), message.headings) || [];
  return joined;
}

/** What the reader has open in a stage, by name: `{ rows, tabs }`, off its `rows` message, whose
 * `open` and `tabs` are places in the lists `marks` holds. Null for a message naming a place
 * neither has. */
export function openRowNames(marks, message) {
  if (!marks) return null;
  function names(stored, sent) {
    if (!Array.isArray(sent) || sent.length > stored.length) return null;
    var out = [];
    for (var i = 0; i < sent.length; i++) {
      if (!Number.isInteger(sent[i]) || sent[i] < 0 || sent[i] >= stored.length) return null;
      out.push(stored[sent[i]]);
    }
    return out;
  }
  var rows = names(marks.rows, message.open);
  var tabs = names(marks.tabs, message.tabs);
  return rows && tabs ? { rows: rows, tabs: tabs } : null;
}

/** openRowNames's answer as the message that opens the same rows and tabs in a stage named by
 * `marks`, which a push may have put others in. */
export function openRowPlaces(marks, names) {
  function places(stored, wanted) {
    var out = [];
    stored.forEach(function (name, i) { if (name && wanted.indexOf(name) !== -1) out.push(i); });
    return out;
  }
  return { type: 'rows', open: places(marks.rows, names.rows), tabs: places(marks.tabs, names.tabs) };
}
