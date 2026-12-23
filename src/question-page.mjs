// A round that asks: one question on screen at a time, its pictures beside it, one shown at
// a time by name. Three parts: what goes on such a page (`asksOnPages`, `picturesOf`, pure),
// how one question is laid out (`questionLayout`, given the pieces src/render.mjs drew), and
// `makeQuestionPage`, self-contained and spliced into the page's script by `.toString()`.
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

/** What a picture nobody titled is called: a text's opening heading, a file's name, a nested
 * question's prompt, else what it is. */
function ownName(block) {
  if (block.title) return block.title;
  if (block.kind === 'markdown') {
    const text = String(block.text || '').trim();
    const heading = /^#{1,6}[ \t]+([^\n]+)/.exec(text);
    if (heading) return heading[1].replace(/[ \t]+#+$/, '').replace(/[*_`]/g, '').trim() || KIND_NAMES.markdown;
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

/** The way from the round's other blocks to its first question, after the last of them. */
export const LEAD_FOOT = `<div class="ask-foot ask-lead-foot">${moveButton(1, `To the questions${NEXT}`)}</div>`;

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
 * `html` it is drawn as and `framed` true where what it holds brings its own box; `choice` is
 * the answer's. `last` is true on the round's last question, `sendable` while the round is unsent. */
export function questionLayout({ head, answer, pictures, choice, last = false, sendable = true }) {
  const foot = `<div class="ask-foot">${moveButton(-1, `${BACK}Back`)}${wayOn(last, sendable)}</div>`;
  const rest = `<div class="ask-answer">${answer}${foot}</div>`;
  if (!pictures.length) return `${head}
  ${rest}`;
  const first = opensOn(pictures, choice);
  const tabs = pictures.map(p =>
    `<button type="button" class="ask-tab" data-ask-picture="${esc(p.key)}" title="${esc(p.name)}"${p === first ? ' aria-current="true"' : ''}><span>${esc(p.name)}</span></button>`).join('');
  const drawn = pictures.map(p =>
    `<div class="ask-picture${p === first ? ' is-shown' : ''}" data-picture-key="${esc(p.key)}"${p.option !== undefined ? ` data-option="${esc(p.option)}"` : ''}${p.framed ? ' data-framed' : ''}><p class="ask-picture-name">${esc(p.name)}</p>${p.html}</div>`).join('\n');
  return `${head}
  <div class="ask-pane">
    <div class="ask-tabs"><div class="ask-names">${tabs}</div><button type="button" class="ask-full">${FULL}<span>Full size</span></button></div>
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
 * - `fillRow`: src/over-page.mjs's.
 *
 * Answers `refresh()`, the round on screen or an answer changed; `reveal(el)`, put the
 * question and the picture `el` sits in on screen, in whatever round; `see(question,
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
    all('.ask-move', on || section).forEach(function (btn) {
      var to = i + Number(btn.getAttribute('data-ask-move'));
      btn.disabled = to < 0 || to >= steps.length;
    });
    if (on) {
      var last = i === steps.length - 1;
      hide(on.querySelector('.ask-move[data-ask-move="1"]'), last);
      hide(on.querySelector('.ask-send'), !last || !opts.sendable(section));
    }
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

  return { refresh: refresh, reveal: reveal, see: see, asks: asks, split: function () { return document.body.classList.contains('asks-split'); } };
}
