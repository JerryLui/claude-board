// A round that asks: one question on screen at a time, its pictures beside it, one shown at
// a time by name. Four parts: what goes on such a page (`asksOnPages`, `picturesOf`, pure),
// how the part read first is drawn (`leadRole` to `leadFoot`), how one question is laid out
// (`questionLayout`, given the pieces src/render.mjs drew), and `makeQuestionPage`, self-contained and spliced into the page's script by `.toString()`.
// Every question and every picture is in the page; the rules that show one are the `.ask-*`
// ones in src/styles.mjs, all under `body.asks-page`, so a saved round stacks them.

import { strokeIcon } from './icon.mjs';
import { nameOfRound } from './round-name.mjs';
import { esc } from './track-bar.mjs';

/** Whether `round` shows its questions one at a time: it asks one at its top level, and is no
 * go page or landing, whether its post said so or it reads as one. `blocks` may be the whole
 * board's. */
export function asksOnPages(round, blocks) {
  if (!round || nameOfRound(round, blocks).page) return false;
  return (blocks || []).some(b => b && b.round === round.n && b.kind === 'question');
}

const KIND_NAMES = { markdown: 'Text', code: 'Code', mermaid: 'Diagram', html: 'Picture', question: 'Question' };

/** The heading a text opens on, without its marks, or ''. */
function openingHeading(block) {
  const heading = /^#{1,6}[ \t]+([^\n]+)/.exec(String(block.text || '').trim());
  return heading ? heading[1].replace(/[ \t]+#+$/, '').replace(/[*_`]/g, '').trim() : '';
}

/** What a picture nobody titled is called: a text's opening heading, a file's name, a nested
 * question's prompt, else what it is. */
function ownName(block) {
  if (block.title) return block.title;
  if (block.kind === 'markdown') {
    const text = String(block.text || '').trim();
    if (/^#{1,6}[ \t]+[^\n]/.test(text)) return openingHeading(block) || KIND_NAMES.markdown;
    const image = /^!\[([^\]\n]*)\]\([^)\n]*\)$/.exec(text);
    if (image) return image[1].trim() || KIND_NAMES.html;
  }
  if (block.kind === 'code' && block.source && block.source.path) return String(block.source.path).split('/').pop();
  if (block.kind === 'question' && block.prompt) return block.prompt;
  return KIND_NAMES[block.kind] || 'More';
}

/** The pictures of a question, in the order its page names them: what its context holds, its
 * options' own, then how it looks today. Each is `{ key, name }` with either `block` or a
 * plain option's `preview`; `option` is the label of the option it draws, and `about` the
 * comparison it is one side of. `key` holds through an amend, which mints a nested block a
 * new id. */
export function picturesOf(question) {
  const out = [];
  const add = (key, name, rest) => {
    const taken = out.filter(p => p.said === name).length;
    out.push({ key, said: name, name: taken ? `${name} ${taken + 1}` : name, ...rest });
  };
  const draw = (block, key, name, option, about) => {
    if (!block) return;
    if (block.kind !== 'compare') { add(key, name || ownName(block), { block, option, about }); return; }
    const whole = name || block.title || '';
    for (const at of ['left', 'right']) {
      const side = block[at];
      if (side?.block) draw(side.block, `${key}-${at}`, [whole, side.label].filter(Boolean).join(': '), option, block);
    }
  };
  (question.context || []).forEach((c, i) => draw(c, `c${i + 1}`));
  (question.options || []).forEach((o, i) => {
    if (o?.block) draw(o.block, `o${i + 1}`, o.label, o.label);
    else if (o?.preview) add(`o${i + 1}`, o.label, { preview: o.preview, option: o.label });
  });
  draw(question.today, 'today', 'Today');
  return out.map(({ said, ...picture }) => picture);
}

const icon = (path, size = 18) => strokeIcon(path, size);
const BACK = icon('<path d="M14.5 6l-6 6 6 6"/>');
const NEXT = icon('<path d="M9.5 6l6 6-6 6"/>');
const FULL = icon('<path d="M8 16L18 6M9.5 6H18v8.5"/>', 16);

const moveButton = (by, inner, hidden = false) => `<button type="button" class="ask-move" data-ask-move="${by}"${hidden ? ' hidden' : ''}>${inner}</button>`;

/** The way on from a question: Next, or on the round's last one Send, the bar's own (the page's
 * script moves the two when an amend changes which question is last). */
const wayOn = (last, sendable) => `${moveButton(1, `Next${NEXT}`, last)}<button type="button" class="ask-move ask-send"${last && sendable ? '' : ' hidden'}>Send</button>`;

/** What the button after the part read first says; spliced into the page's script too. */
export function toQuestions(n) {
  return n === 1 ? 'To the question' : 'To the ' + n + ' questions';
}

/** The way from the part read first to the `n` questions, after the last of its blocks. */
export const leadFoot = n => `<div class="ask-foot ask-lead-foot">${moveButton(1, `<span class="ask-to">${toQuestions(n)}</span>${NEXT}`)}</div>`;

/** The top of the part read first. `title` is the round's, its work left out; it stands in for
 * a heading only where the block after it has none of its own (src/styles.mjs). */
export function leadTop(title) {
  const said = String(title || '').replace(/^[^:]*:\s+(?=\S)/, '');
  return `<div class="lead-top"><p class="lead-eye">Read first</p><h2 class="lead-title">${esc(said.charAt(0).toUpperCase() + said.slice(1))}</h2></div>`;
}

const DECIDED = /^(decided|settled|fixe[sd]|(stated |this round's )?defaults)\b|\b(fixes,? taken|taken (for you|as (given|defaults)))\b/i;
// What holds unless the reader objects: decided too as a heading, and never closed as a text.
const OBJECTS = /\b(veto(ed)?|unless\s+you|comment\s+to)\b/i;
const isDecided = name => DECIDED.test(name) || OBJECTS.test(name);

/** The class a block of the part read first is drawn by, `first` true for the one it opens on:
 * the opening text, what is looked at, the numbered lines, a closed row under the block's name,
 * and `lead-text` for a text with no name to close it under, or one the reader may object to. */
export function leadRole(block, first) {
  if (['html', 'mermaid', 'compare', 'strip'].includes(block.kind)) return 'lead-drawing';
  if (block.error) return 'lead-text';
  if (block.kind === 'markdown') {
    if (first) return 'lead-open';
    if (/<img\b|<pre class="mermaid"/.test(block.html || '')) return 'lead-drawing';
  }
  const name = block.title || (block.kind === 'code' ? block.source?.path : openingHeading(block));
  if (!name) return 'lead-text';
  if (isDecided(name)) return 'lead-decided';
  return block.kind === 'markdown' && OBJECTS.test(block.text) ? 'lead-text' : 'lead-row';
}

/** The least and the most a diagram read first is scaled by, its text being 13px as drawn: the
 * page's small text, 14.5px, and 17px. */
export const LEAD_SCALE = { least: 14.5 / 13, most: 17 / 13 };

/** How much a closed row holds, said at its right end; '' for a text that is no list. */
export function leadCount(block) {
  const text = String(block.text || '').replace(/\n$/, '');
  const [n, one] = block.kind === 'code' ? [text.split('\n').length, 'line'] : [(text.match(/^(?:[-*+]|\d+[.)])[ \t]/gm) || []).length, 'point'];
  return n > 1 || (n && one === 'line') ? `${n} ${one}${n === 1 ? '' : 's'}` : '';
}

/** The elements `html` is made of at its top level, or null where it does not read as that:
 * src/markdown.mjs closes what it opens and escapes every other angle bracket. */
function topLevel(html) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (const tag of html.matchAll(/<(\/?)([a-z][a-z0-9]*)[^>]*>/g)) {
    if (tag[1]) depth--;
    else if (!/^(br|hr|img|input)$/.test(tag[2])) depth++;
    if (depth < 0) return null;
    if (depth === 0) { out.push(html.slice(from, tag.index + tag[0].length)); from = tag.index + tag[0].length; }
  }
  return depth === 0 && !html.slice(from).trim() ? out : null;
}

/** A paragraph as its first sentence, the page's one line, and the rest under it. A sentence
 * ends outside every tag, or with the bold that says it. */
function firstLine(p) {
  const inner = p.slice(3, -4);
  let depth = 0;
  let end = inner.length;
  for (const at of inner.matchAll(/<(\/?)[a-z][^>]*>|[.!?](?=(<\/(?:strong|em)>)*\s+(?:<[a-z]+[^>]*>)*["\u201c]?[\p{Lu}\d])/gu)) {
    if (at[0][0] === '<') { depth += at[1] ? -1 : 1; continue; }
    const closes = at[2] ? /^(?:<\/(?:strong|em)>)+/.exec(inner.slice(at.index + 1))[0] : '';
    if (depth !== (closes.match(/</g) || []).length || at.index < 8) continue;
    end = at.index + 1 + closes.length;
    break;
  }
  const rest = inner.slice(end).trim();
  return `<p class="lead-line">${inner.slice(0, end)}</p>${rest ? `<p>${rest}</p>` : ''}`;
}

/** A text of the part read first, its first sentence set as the page's line where it is the
 * `opening` one, a line all in bold as a heading, and its numbered lists, with any list under a
 * heading of what is decided (or the whole text is `decided`), as numbered lines. */
export function leadText(html, { opening = false, decided = false } = {}) {
  const parts = topLevel(html);
  if (!parts) return html;
  let settled = decided;
  return parts.map((part, i) => {
    const sub = /^<p><strong>([^<]{1,80})<\/strong>:?<\/p>$/.exec(part);
    if (sub || /^<h[1-6]/.test(part)) {
      settled = decided || isDecided(sub ? sub[1] : part.replace(/<[^>]*>/g, ''));
      return sub ? `<p class="lead-sub" role="heading" aria-level="4"><strong>${sub[1].replace(/:$/, '')}</strong></p>` : part;
    }
    if (part.startsWith('<ol') || (settled && part.startsWith('<ul'))) return part.replace(/^<([ou]l)/, '<$1 class="lead-points" role="list"');
    return opening && i === 0 && part.startsWith('<p>') ? firstLine(part) : part;
  }).join('');
}

/** A drawn block as a closed row: `section` its markup without its title, which `name` is, and
 * `chip` its verdict. */
export function leadRow(section, name, count, chip) {
  const at = section.indexOf('>') + 1;
  const end = section.lastIndexOf('</section>');
  return `${section.slice(0, at)}<details class="lead-more"><summary>${name}<span class="lead-count">${esc(count)}</span>${chip}</summary><div class="lead-in">${section.slice(at, end)}</div></details>${section.slice(end)}`;
}

/** The bar's row of steps, which the page's script fills. */
export const ASK_STEPS = '<nav class="ask-steps" aria-label="Questions"></nav>';

/** The picture a question opens on: the one of an option in `choice`, else the first. */
function opensOn(pictures, choice) {
  const picked = [].concat(choice ?? []);
  return pictures.find(p => p.option !== undefined && picked.includes(p.option)) || pictures[0];
}

/** One question's page, in the order it is read on a narrow window and by a keyboard on any:
 * what is asked (`head`), its pictures, then the answer (`answer`: options, note, Defer) and
 * the way on. A wide window stands the pictures beside both. `pictures` is its `picturesOf`, each with the
 * `html` it is drawn as, `framed` true where what it holds brings its own box and `commentable`
 * where it is a mock or a diagram; `comment(hidden)` draws the one Comment button of them all;
 * `choice` is the answer's. `last` is true on the round's last question, `sendable` while the round is unsent. */
export function questionLayout({ head, answer, pictures, comment, choice, last = false, sendable = true }) {
  const foot = `<div class="ask-foot">${moveButton(-1, `${BACK}Back`)}${wayOn(last, sendable)}</div>`;
  const rest = `<div class="ask-answer">${answer}${foot}</div>`;
  if (!pictures.length) return `${head}
  ${rest}`;
  const first = opensOn(pictures, choice);
  const tabs = pictures.map(p =>
    `<button type="button" class="ask-tab" data-ask-picture="${esc(p.key)}" title="${esc(p.name)}"${p === first ? ' aria-current="true"' : ''}><span>${esc(p.name)}</span></button>`).join('');
  const drawn = pictures.map(p =>
    `<div class="ask-picture${p === first ? ' is-shown' : ''}" data-picture-key="${esc(p.key)}"${p.option !== undefined ? ` data-option="${esc(p.option)}"` : ''}${p.framed ? ' data-framed' : ''}${p.commentable ? ' data-commentable' : ''}><p class="ask-picture-name">${esc(p.name)}</p>${p.html}</div>`).join('\n');
  const button = pictures.some(p => p.commentable) ? comment(!first.commentable) : '';
  return `${head}
  <div class="ask-pane">
    <div class="ask-tabs"><div class="ask-names">${tabs}</div>${button}<button type="button" class="ask-full">${FULL}<span>Full size</span></button></div>
    <div class="ask-pictures">${drawn}</div>
  </div>
  ${rest}`;
}

/** The question page's script. `opts`:
 *
 * - `section()`: the section of the round on screen;
 * - `stands(qid, widget)`: `{ status, choice }`, where a question's answer stands;
 * - `moved(el)`: the reader went to the step `el` (the section itself for the blocks before
 *   the questions);
 * - `sendable(section)`: whether the round can still be sent from here;
 * - `send()`: the bar's Send, pressed;
 * - `full(question, btn)`: open the question's pictures at full size;
 * - `kept`, `keep(state)`: what a reload brings back, and where it is put;
 * - `fillRow`: src/over-page.mjs's;
 * - `beside`: the least width, in px, a question stands beside its pictures at (src/styles.mjs);
 * - `toQuestions`: the one above.
 *
 * Answers `refresh()`, the round on screen or an answer changed; `reveal(el)`, put the
 * question and the picture `el` sits in on screen, in whatever round, and a closed row open; `see(question,
 * picture)`, show that one; `asks(section)`; and `split()`, whether the question on screen has
 * pictures beside it. */
export function makeQuestionPage(opts) {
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

  return { refresh: refresh, reveal: reveal, see: see, asks: asks, split: function () {
    return document.body.classList.contains('asks-split') && !!window.matchMedia && window.matchMedia('(min-width: ' + opts.beside + 'px)').matches;
  } };
}
