// The list of rounds: every round of every board of a work, newest first, each with what was
// answered on it. Drawn from the pages the outline is (`missionPages`), in one go with it, so
// the two never tell two stories. `roundsListModel` is pure; `roundsListMarkup` is the model
// drawn with one line marked as the round on screen; `roundsBar` holds the button that opens it
// and the yellow one back to the round that waits (src/left-round.mjs says which); and
// `makeRoundsList`, self-contained and spliced into a board's page by `.toString()`, opens and
// closes it, answers a press on a line and on the yellow button, and takes on a newer list. The
// rules are the `.rounds-*` ones in src/styles.mjs.

import { strokeIcon } from './icon.mjs';
import { dayTeller, ICONS, shortTitle } from './outline.mjs';
import { dayOf, esc } from './track-bar.mjs';

/** How many of a round's answers its line tells before "and N more". */
const ENTRIES_TOLD = 2;
/** The mark of the button's item in the ⋯ menu: what was, a clock turned back. */
export const ROUNDS_ICON = strokeIcon('<path d="M4.6 9A8 8 0 1 1 4 12.6M4.4 4.6V9h4.4M12 8v4.4l2.8 1.7"/>', 16);
/** And of the yellow button's: an arrow back. */
export const ROUND_BACK_ICON = strokeIcon('<path d="M20 12H4.8M11 5.6L4.6 12l6.4 6.4"/>', 16);
/** The most characters a written answer opens with. */
const OPENING_CHARS = 80;
const TICK = strokeIcon('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 12);

const plain = text => String(text ?? '').replace(/\s+/g, ' ').trim();

/** An option's label without the letter it opens with ("a) ") and a closing "(Recommended)". */
const barePick = label => plain(label).replace(/^\(?[a-z]\)\s+(?=\S)/i, '').replace(/(\S)\s*\(recommended\)$/i, '$1');

function opening(text) {
  const words = plain(text);
  if ([...words].length <= OPENING_CHARS) return words;
  const cut = new RegExp(`^.{1,${OPENING_CHARS}}(?=\\s)`, 'u').exec(words)?.[0] ?? [...words].slice(0, OPENING_CHARS).join('');
  return `${cut}…`;
}

const BLANK = Object.freeze({ text: 'No answer', given: false });

/** What one question of a sent round got: `{ text, given }`, `given` where it got an answer,
 * in a pick or in words. */
function entryOf({ widget, status, choice, noted }) {
  if (status === 'deferred') return { text: 'Deferred', given: false };
  const picks = status === 'unanswered' ? [] : [choice ?? []].flat();
  const text = widget === 'text' ? opening(picks[0]) : (widget === 'rank' ? picks.slice(0, 1) : picks).map(barePick).filter(Boolean).join(', ');
  if (text) return { text, given: true };
  return noted ? { text: 'Note only', given: true } : BLANK;
}

/** The second line of round `r`: `{ is, entries, more, ticked }`, `is` how the round stands
 * ('owed', 'open', 'closed', 'discussed' or 'sent'), `entries` what it says, `more` how many
 * answers those leave out. */
function saidOf(r, saved) {
  const says = (is, ...entries) => ({ is, entries, more: 0, ticked: false });
  if (r.owed && !saved) return says('owed', 'Waits on you');
  if (r.closed) {
    if (!r.asks) return says('closed', 'Closed by its session, asked nothing');
    return says('closed', saved ? 'Closed by its session' : 'Closed by its session, can still be sent');
  }
  if (r.open) return says('open', r.asks ? 'Not answered' : 'Asked nothing');
  const answers = r.asked.map(entryOf);
  const told = answers.slice(0, ENTRIES_TOLD).map(a => a.text);
  const more = answers.length - told.length;
  if (r.discussed) {
    // Handed over with nothing filled in, "No answer" twice would say nothing more.
    const filled = answers.some(a => a !== BLANK);
    return { ...says('discussed', 'Discussed in chat', ...(filled ? told : [])), more: filled ? more : 0 };
  }
  if (!answers.length) return says('sent', 'Asked nothing');
  return { is: 'sent', entries: told, more, ticked: answers.some(a => a.given) };
}

/** The list over a work's `pages` (`missionPages`): `{ others, lines }`, or null for a work of
 * one round. `others` counts the rounds beside the one on screen; `lines` is every round once,
 * newest first, each `{ round, order, kind, title, number, day, owed, said }`: `order` its place
 * in the order they were posted, from 0; `kind` its group in the outline; `number` "Round 2"
 * where another line has the same title, else ''; `said` its second line (`saidOf`).
 *
 * `now` is the time a day's year is told against, as `outlineModel` takes it, and the day that
 * reads "Today"; without it every day is a date. `saved` is a board opened from disk: nothing
 * there is owed or waits. */
export function roundsListModel(pages, { now = null, saved = false } = {}) {
  const { rounds } = pages;
  if (rounds.length < 2) return null;
  const dated = dayTeller(rounds, now);
  const today = now === null ? null : dayOf(now, now);
  const day = r => (dated(r) === today ? 'Today' : dated(r));
  const titleOf = r => (r.page === 'landing' && r.title) || shortTitle(r);
  const titled = new Map();
  for (const r of rounds) titled.set(titleOf(r), (titled.get(titleOf(r)) || 0) + 1);
  const lines = rounds.map((r, order) => ({
    round: r,
    order,
    kind: r.page || (r.asks ? 'questions' : 'others'),
    title: titleOf(r),
    number: titled.get(titleOf(r)) > 1 ? `Round ${r.n}` : '',
    day: day(r),
    owed: r.owed && !saved,
    said: saidOf(r, saved),
  }));
  return { others: rounds.length - 1, lines: lines.reverse() };
}

/** The list drawn, hidden until its page opens it, or an empty string for a null `model`.
 * `board` and `round` name the round on screen; a line of `board` links by its fragment alone,
 * so it works on a page opened from disk.
 *
 * What the page's script reads: `data-others` on the root; on each `a.rounds-line` its
 * `data-board`, `data-round` and `data-order`, with `data-owed` and `data-asks` standing only
 * where they hold. The round on screen is `is-current` with `aria-current` and its
 * `.rounds-here` shown. `.rounds-more` stands beside `.rounds-entries`, so those alone are cut. */
export function roundsListMarkup(model, { board = null, round = null } = {}) {
  if (!model) return '';
  const line = ({ round: r, order, kind, title, number, day, owed, said }) => {
    const current = r.board === board && r.n === round;
    const href = r.board === board ? `#round:${r.n}` : r.href;
    return `<li><a class="rounds-line${current ? ' is-current' : ''}${owed ? ' is-owed' : ''}" href="${esc(href)}" data-board="${esc(r.board)}" data-round="${r.n}" data-order="${order}"${owed ? ' data-owed' : ''}${r.asks ? ' data-asks' : ''}${current ? ' aria-current="page"' : ''}>`
      + `<span class="rounds-mark" data-kind="${kind}">${ICONS[kind]}</span> `
      + `<span class="rounds-title"><span class="rounds-name">${esc(title)}</span>${number ? ` <small class="rounds-number">${number}</small>` : ''}</span> `
      + `<span class="rounds-said" data-said="${said.is}">${said.ticked ? `<span class="rounds-tick">${TICK}</span>` : ''}<span class="rounds-entries">${esc(said.entries.join(' · '))}</span>${said.more ? ` <span class="rounds-more">· and ${said.more} more</span>` : ''}<span class="rounds-here"${current ? '' : ' hidden'}> · you are here</span></span> `
      + `<small class="rounds-day">${esc(day)}</small></a></li>`;
  };
  return `<div class="rounds-list" id="rounds-list" data-others="${model.others}" hidden><ol aria-label="Rounds, newest first">${model.lines.map(line).join('')}</ol></div>`;
}

/** The row of buttons that lead to another round: the one that opens the list `list`
 * (`roundsListMarkup`), hidden where there is none, and the yellow one, a link hidden until the
 * page's script gives it a round to go back to and its words, whole and short, or its arrow alone
 * where the header has room for neither. The page draws it in three places, of which the
 * stylesheet shows one: under the title, among the header's controls on a full-page round, and on
 * a phone in a row under the header. */
export function roundsBar(list) {
  const others = /data-others="(\d+)"/.exec(list)?.[1];
  return `<div class="rounds-bar"><button type="button" class="rounds-open" title="Earlier rounds" aria-expanded="false" aria-controls="rounds-list"${others ? '' : ' hidden'}><span class="rounds-word">Earlier rounds · </span><span class="rounds-count">${others ?? ''}</span></button><a class="rounds-back" hidden>${ROUND_BACK_ICON}<span class="rounds-back-whole"></span><span class="rounds-back-short"></span></a></div>`;
}

/** The list's script. `opts`:
 *
 * - `board`, `go(n)`: the board on screen and how it shows its round `n`;
 * - `leaving(a)`: the link `a` to a round of another board was pressed and the browser is about
 *   to follow it; answers whether it opens in this tab;
 * - `refresh()`: reads the list again;
 * - `sent(n)`: whether round `n` of the board on screen is sent, which the page may know before
 *   its list does;
 * - `left`, `returnTo`: the rounds this tab left (`keepLeft`) and `roundToReturnTo`, both of
 *   src/left-round.mjs; without `left` there is no yellow button;
 * - `landed()`: whether the page has reached the round its address names;
 * - `back(to)`: goes back to round `to`, `{ board, n }`: shows it where it is of this board, else
 *   the browser is about to load it here.
 *
 * Answers `show(n)`, the page now shows round `n`; `take(fresh)`, the list as the daemon draws it
 * now, or null for none, put in the old one's place with what the reader had there: open or
 * not, the scroll and the focus; and `placed()`, the button moved. */
export function makeRoundsList(opts) {
  var current = null;
  var readOn = new Date().toDateString();

  function all(sel, from) { return Array.prototype.slice.call((from || document).querySelectorAll(sel)); }
  function list() { return document.querySelector('div.rounds-list'); }
  function isOpen() { var root = list(); return !!root && !root.hasAttribute('hidden'); }
  function within(el, sel) { return !!(el && el.closest && el.closest(sel)); }
  function hide(el, on) { if (on) el.setAttribute('hidden', ''); else el.removeAttribute('hidden'); }
  function same(a) {
    return function (b) { return b.getAttribute('data-board') === a.getAttribute('data-board') && b.getAttribute('data-round') === a.getAttribute('data-round'); };
  }

  /** The button on screen, or the menu it is an item of: on a phone a full-page round's header
   * has room for no other. */
  function button() {
    return all('button.rounds-open').filter(function (b) {
      return !b.getClientRects || (b.getClientRects().length > 0 && getComputedStyle(b).visibility !== 'hidden');
    })[0] || document.querySelector('button.corner-more-btn');
  }

  /** The round to go back to, its line's facts and the line itself, or null. */
  function waiting() {
    var root = list();
    if (!opts.left || !root || current === null) return null;
    return opts.returnTo(all('a.rounds-line', root).map(function (a) {
      var board = a.getAttribute('data-board');
      var n = Number(a.getAttribute('data-round'));
      var is = a.querySelector('.rounds-said').getAttribute('data-said');
      var sent = is === 'sent' || is === 'discussed' || (board === opts.board && opts.sent(n));
      return { board: board, n: n, order: Number(a.getAttribute('data-order')), owed: a.hasAttribute('data-owed') && !sent, sent: sent, line: a };
    }), opts.left.rounds(), { board: opts.board, n: current });
  }

  function drawBack() {
    var to = waiting();
    var held = within(document.activeElement, 'a.rounds-back');
    all('a.rounds-back').forEach(function (a) {
      hide(a, !to);
      if (!to) return;
      var what = to.line.hasAttribute('data-asks') ? 'open question' : 'page that waits';
      a.setAttribute('href', to.line.getAttribute('href'));
      a.setAttribute('data-board', to.board);
      a.setAttribute('data-round', String(to.n));
      a.setAttribute('aria-label', 'Back to the ' + what);
      a.setAttribute('title', 'Back to the ' + what);
      a.querySelector('.rounds-back-whole').textContent = 'Back to the ' + what;
      a.querySelector('.rounds-back-short').textContent = what.charAt(0).toUpperCase() + what.slice(1);
    });
    if (held && !to) button().focus({ preventScroll: true });
  }

  function goBack(a, ev) {
    var to = { board: a.getAttribute('data-board'), n: Number(a.getAttribute('data-round')) };
    if (to.board === opts.board) ev.preventDefault();
    else if (!opts.leaving(a)) return;
    opts.left.returned(to, current);
    if (to.board === opts.board) current = to.n;
    opts.back(to);
  }

  function mark(root) {
    all('a.rounds-line', root).forEach(function (a) {
      var here = a.getAttribute('data-board') === opts.board && Number(a.getAttribute('data-round')) === current;
      a.classList.toggle('is-current', here);
      if (here) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
      hide(a.querySelector('.rounds-here'), !here);
    });
  }

  function drawButtons() {
    var root = list();
    var open = isOpen();
    document.body.classList.toggle('has-rounds', !!root);
    all('button.rounds-open').forEach(function (b) {
      hide(b, !root);
      b.disabled = false;
      b.setAttribute('aria-expanded', open ? 'true' : 'false');
      b.querySelector('.rounds-count').textContent = root ? root.getAttribute('data-others') : '';
    });
    drawBack();
  }

  /** Hangs the open list from its button, inside the window, under the header where the button
   * has scrolled away behind it. */
  function place() {
    if (!isOpen() || typeof getComputedStyle !== 'function') return;
    var root = list();
    var from = button();
    var at = from.getBoundingClientRect();
    var head = document.querySelector('header.board-head');
    var room = root.parentElement.getBoundingClientRect();
    var under = from.closest('.board-head-ident, .rounds-row');
    var left = under ? under.getBoundingClientRect().left : at.right - root.offsetWidth;
    var top = Math.max(at.bottom, from.closest('header') ? 0 : head.getBoundingClientRect().bottom) + 8;
    root.style.left = Math.max(room.left + 10, Math.min(left, room.right - 10 - root.offsetWidth)) + 'px';
    root.style.top = top + 'px';
    root.style.maxHeight = Math.max(120, window.innerHeight - top - 10) + 'px';
  }

  function setOpen(on, back) {
    var root = list();
    if (!root || on === isOpen()) return;
    hide(root, !on);
    drawButtons();
    if (!on) {
      if (back) button().focus({ preventScroll: true });
      return;
    }
    place();
    var line = root.querySelector('a.is-current') || root.querySelector('a.rounds-line');
    line.focus({ preventScroll: true });
    var past = line.getBoundingClientRect().bottom - root.getBoundingClientRect().bottom;
    if (past > 0) root.scrollTop += past + 8;
    // Drawn on another day, it calls the wrong one today.
    if (readOn !== new Date().toDateString()) opts.refresh();
  }

  function take(fresh) {
    readOn = new Date().toDateString();
    var old = list();
    if (!fresh) {
      if (old) old.remove();
      drawButtons();
      return;
    }
    mark(fresh);
    if (!old) {
      var row = document.querySelector('div.rounds-row');
      var kin = Array.prototype.slice.call(row.parentElement.children);
      row.parentElement.insertBefore(fresh, kin[kin.indexOf(row) + 1] || null);
      drawButtons();
      return;
    }
    var at = document.activeElement;
    var held = within(at, '.rounds-list') ? at : null;
    var scrolled = old.scrollTop;
    var edge = old.getBoundingClientRect().top;
    // Scrolled, the reader keeps the line at the top there, whatever came in over it.
    var first = scrolled > 0 ? all('a.rounds-line', old).filter(function (a) { return a.getBoundingClientRect().bottom > edge; })[0] : null;
    var stood = first && first.getBoundingClientRect().top;
    hide(fresh, !isOpen());
    old.replaceWith(fresh);
    drawButtons();
    place();
    fresh.scrollTop = scrolled;
    var still = first && all('a.rounds-line', fresh).filter(same(first))[0];
    if (still) fresh.scrollTop += still.getBoundingClientRect().top - stood;
    var heir = held && all('a.rounds-line', fresh).filter(same(held))[0];
    if (heir) heir.focus({ preventScroll: true });
  }

  document.addEventListener('click', function (ev) {
    if (within(ev.target, 'button.rounds-open')) { setOpen(!isOpen(), true); return; }
    var line = within(ev.target, 'a.rounds-line, a.rounds-back') ? ev.target.closest('a') : null;
    if (!line) return;
    setOpen(false, true);
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button > 0) return;
    if (line.classList.contains('rounds-back')) { goBack(line, ev); return; }
    if (line.getAttribute('data-board') !== opts.board) { opts.leaving(line); return; }
    ev.preventDefault();
    opts.go(Number(line.getAttribute('data-round')));
  });
  document.addEventListener('pointerdown', function (ev) {
    if (!within(ev.target, '.rounds-list, button.rounds-open')) setOpen(false, false);
  });
  // Tab out of it, and a press in the menu that opened it handing the focus back to its button.
  document.addEventListener('focusin', function (ev) {
    if (!within(ev.target, '.rounds-list, button.rounds-open, button.corner-more-btn')) setOpen(false, false);
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape' || !isOpen()) return;
    ev.preventDefault();
    ev.stopPropagation();
    setOpen(false, true);
  }, true);
  // A mock's frame keeps its presses to itself; the page hears that the focus went into one.
  window.addEventListener('blur', function () {
    if (!isOpen()) return;
    setTimeout(function () {
      if (document.activeElement && document.activeElement.tagName === 'IFRAME') setOpen(false, false);
    }, 0);
  });
  document.addEventListener('scroll', place, { capture: true, passive: true });
  window.addEventListener('resize', place);
  // The browser's Back may bring the page as it was before the tab showed another.
  window.addEventListener('pageshow', function (ev) {
    if (!ev.persisted || !opts.left) return;
    opts.left.read();
    drawBack();
  });
  drawButtons();

  return {
    show: function (n) {
      if (opts.left && current !== null && n !== current && opts.landed()) opts.left.leave(current);
      current = n;
      if (list()) mark(list());
      drawBack();
    },
    take: take,
    placed: place,
  };
}
