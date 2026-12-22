// What an html stage names in its own html: its parts, its Show steps, its figures and its
// graphs. The one reader of those names. The store's summaries read it (src/mission-pages.mjs),
// and the page's copy of a block carries it (src/render.mjs's boardForClient), because a
// stage's messages bring no name: the board joins the positions a stage reports to the names
// it stored itself.
//
// `joinStageMarks` and `stageMarksOf` are spliced into the page's script by
// `.toString()`, so each names nothing outside itself.

import { attrValue, elementText, figureName, htmlBodyRootFrom, stepsToPath } from './anchor.mjs';

// What was read of a stage's html, by its block's stored `sha`, which names the html: a page
// view asks it of every stage of its board, megabytes to parse. Names alone are held, for so
// many stages, then all are let go. Every reader is handed the same object, so none writes to it.
const readBySha = new Map();
const HELD_READS = 4096;

/** What `read(html)` makes of `html`, read once per `sha` when it has one. */
function bySha(read, html, sha) {
  if (!sha) return read(html);
  const key = `${read.name}:${sha}`;
  let names = readBySha.get(key);
  if (!names) {
    if (readBySha.size >= HELD_READS) readBySha.clear();
    readBySha.set(key, names = read(html));
  }
  return names;
}

/** The names in an html block's stage: `marks` (`readMarks`) and `headings` (`readHeadings`). */
export const stageMarks = ({ html, sha }) => bySha(readMarks, html, sha);
export const stageHeadings = ({ html, sha }) => bySha(readHeadings, html, sha);

const NAMES_SOMETHING = /data-(?:part|bit)|<figure|mermaid/i;

/** `{ parts, steps, figures, graphs }`, each in document order. A part (`data-part`) and a
 * step (`data-bit`) are `{ name, own, hood }`, the flags whether it sits in a `data-own` or
 * `data-hood` element, itself included; one with an empty name is left out, as the stage's
 * own script leaves it out of the positions. A figure and a graph are `{ ref, name }`: the
 * anchor path and name of each figure that has one, and the anchor path of each
 * `<pre class="mermaid">` with its figure's name or 'Graph'. A stage naming nothing is told apart by a plain search,
 * since one can run to megabytes of inlined images. */
function readMarks(html) {
  const marks = { parts: [], steps: [], figures: [], graphs: [] };
  if (typeof html !== 'string' || !NAMES_SOMETHING.test(html)) return marks;
  const open = htmlBodyRootFrom(html).children
    .map((node, i) => ({ node, path: [i + 1], own: false, hood: false, figure: '' })).reverse();
  while (open.length) {
    const at = open.pop();
    const { node, path } = at;
    const own = at.own || attrValue(node.attrs, 'data-own') !== null;
    const hood = at.hood || attrValue(node.attrs, 'data-hood') !== null;
    const named = attr => (attrValue(node.attrs, attr) || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const part = named('data-part');
    const step = named('data-bit');
    if (part) marks.parts.push({ name: part, own, hood });
    if (step) marks.steps.push({ name: step, own, hood });
    const figure = node.tag === 'figure' ? figureName(node) : at.figure;
    if (node.tag === 'figure' && figure) marks.figures.push({ ref: stepsToPath(path), name: figure });
    if (node.tag === 'pre' && node.cls && node.cls.includes('mermaid')) marks.graphs.push({ ref: stepsToPath(path), name: figure || 'Graph' });
    for (let i = node.children.length - 1; i >= 0; i--) open.push({ node: node.children[i], path: [...path, i + 1], own, hood, figure });
  }
  return marks;
}

/** The headings of a stage's page, h1 to h3 and in document order: what its parts are called
 * at full size when it marks none itself. As the stage's own script counts them: one with no
 * words is left out, and so is what a browser keeps out of the document. */
function readHeadings(html) {
  const names = [];
  if (typeof html !== 'string' || !/<h[1-3]/i.test(html)) return names;
  const open = [...htmlBodyRootFrom(html).children].reverse();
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

/** The marks a page's copy of block `id` carries, wherever in `blocks` it sits, or null. */
export function stageMarksOf(blocks, id) {
  var found = null;
  function visit(b) {
    if (!b || found) return;
    if (b.id === id) { found = b.marks || null; return; }
    (b.context || []).forEach(visit);
    (b.options || []).forEach(function (o) { if (o) visit(o.block); });
    visit(b.today);
    [b.left, b.right].forEach(function (side) { if (side) visit(side.block); });
    (b.shots || []).forEach(function (s) { if (s) { visit(s.after); visit(s.before); } });
  }
  (blocks || []).forEach(visit);
  return found;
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
