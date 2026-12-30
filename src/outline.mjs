// The outline: every page of a mission on the left of the page being read. Three parts, none
// of which knows the board page: `outlineModel`, pure, over a mission's view
// (src/missions.mjs) and its pages (src/mission-pages.mjs); `outlineMarkup`, the model drawn
// with one entry marked current; and `makeOutline`, self-contained and spliced into a page's
// script by `.toString()`, which opens and closes, follows the reader and reads itself again.
// The rules are the `.outline-*` ones in src/styles.mjs.

import { questionBlocks } from './badge.mjs';
import { strokeIcon } from './icon.mjs';
import { stateWord } from './mission-facts.mjs';
import { missionPages, roundFacts } from './mission-pages.mjs';
import { pictureFragment, pictureKey } from './picture-link.mjs';
import { markSvg } from './styles.mjs';
import { dayOf, esc, frontHref, pageMark } from './track-bar.mjs';

/** The browser's keys for what the reader chose: 'slim' or nothing, and a JSON map of the
 * groups opened (true) or closed (false) by hand. */
export const OUTLINE_KEY = 'cb-outline';
export const OUTLINE_GROUPS_KEY = 'cb-outline-groups';

/** The narrowest window the outline stands beside the page in; under it, it is a drawer.
 * The `.outline-*` rules in src/styles.mjs hold the same number. */
export const OUTLINE_BESIDE_PX = 1000;

/** A round's title without the work it opens with ("Shed: two questions" reads "Two
 * questions"), since the outline stands under that work's name. */
export function shortTitle(r) {
  const short = (r.title || '').replace(/^[^:]{1,80}:\s+(?=\S)/, '');
  return short ? short[0].toUpperCase() + short.slice(1) : `Round ${r.n}`;
}

/** Tells the day a round was posted (`dayOf`), its year against `now`, or without one against
 * the newest of `rounds`' own, so a saved page is the same bytes whenever it is drawn. */
export function dayTeller(rounds, now = null) {
  const nowMs = now ?? Date.parse(rounds.at(-1)?.postedAt);
  return r => dayOf(r.postedAt, nowMs);
}

/** What a landing's rounds are listed as, each by `entryOf`: the one landing's briefs in order,
 * or each landing, newest first, its later briefs under it. Landings of different works go by
 * the work. */
function landingEntries(landings, entryOf) {
  const named = new Set(landings.map(r => r.work.toLowerCase())).size > 1;
  const byLanding = new Map();
  landings.forEach(r => {
    const first = byLanding.get(r.landing);
    if (first) first.later.push(entryOf(r, `Brief ${r.brief}`));
    else byLanding.set(r.landing, { ...entryOf(r, (named && r.work) || `Landing ${r.landing}`), later: [] });
  });
  const all = [...byLanding.values()];
  if (all.length > 1) return all.reverse();
  return [{ ...all[0], label: 'First brief', later: [] }, ...all[0].later];
}

/** `pictures` (`{ name, round, … }`), each with the `note` its row carries: its round, where
 * a picture of another round has the same name, and that round's day too (`day`) where
 * a second board has a round of that number among them. */
function noted(pictures, day) {
  return pictures.map(p => {
    const others = pictures.filter(q => q.name === p.name && q.round !== p.round);
    const on = others.some(q => q.round.n === p.round.n) ? `, ${day(p.round)}` : '';
    return { ...p, note: others.length ? `Round ${p.round.n}${on}` : '' };
  });
}

/** The outline of one mission, or of one board outside any: `{ name, state, step, front,
 * groups }`, or null where there is nothing to move between: a board of no mission holding a
 * single round that is no go page or landing.
 *
 * `view` is the mission's view (`missionView`), null for a board of no mission; `pages` its
 * `missionPages`; `title` the name to use without a view; `now` as `dayTeller` takes it. Every
 * round of `pages.rounds` is an entry exactly once. A group is
 * `{ id, label, note, entry, to, waiting, entries, pictures }`:
 * `entry` the round its own row is, when that row is one, else `to` the round that row goes
 * to, the oldest of the group that waits or its newest; `waiting` the rounds that wait on the
 * PM, drawn on their own whether the group is open or not; `entries` the ones it folds, each
 * `{ round, label, note, later? }`; `pictures` its pictures, each `{ name, block, at?, round,
 * note }`. */
export function outlineModel(view, pages, { title = '', now = null } = {}) {
  const { rounds, landings } = pages;
  const day = dayTeller(rounds, now);
  const entryOf = (round, label) => ({ round, label, note: day(round) });
  if (!view && rounds.length < 2 && !rounds.some(r => r.page)) return null;
  const groups = [];
  const add = (id, label, of, group) => {
    if (!of.length) return;
    groups.push({ id, label, note: '', entry: null, waiting: [], entries: [], pictures: [], to: of.find(r => r.waiting) ?? of.at(-1), ...group });
  };

  const goes = rounds.filter(r => r.page === 'go');
  add('go', 'Go page', goes, {
    entry: goes.at(-1),
    note: goes.length ? day(goes.at(-1)) : '',
    entries: goes.slice(0, -1).reverse().map(r => entryOf(r, 'Earlier go page')),
  });

  add('landing', pages.landingCount > 1 ? 'Landings' : 'Landing', landings, landings.length === 1
    ? { entry: landings[0], note: day(landings[0]) }
    : { note: pages.landingCount > 1 ? String(pages.landingCount) : `${landings.length} briefs`, entries: landings.length ? landingEntries(landings, entryOf) : [] });

  const pictured = rounds.filter(r => r.pictures.length);
  const pictures = noted([...pictured].reverse().flatMap(r => r.pictures.map(p => ({ ...p, round: r }))), day);
  add('pictures', 'Pictures', pictured, { pictures, note: String(pictures.length), to: pictured.at(-1) });

  const listed = (id, label, of, said) => {
    const folded = of.filter(r => !r.waiting).reverse();
    add(id, label, of, {
      waiting: of.filter(r => r.waiting).map(r => entryOf(r, shortTitle(r))),
      entries: folded.map(r => entryOf(r, shortTitle(r))),
      note: folded.length ? said(folded) : '',
    });
  };
  listed('questions', 'Questions', pages.questions, folded => {
    const answered = folded.filter(r => r.answered).length;
    return [answered && `${answered} answered`, folded.length - answered && `${folded.length - answered} closed`].filter(Boolean).join(', ');
  });
  const others = rounds.filter(r => !r.page && !r.asks);
  listed('others', others.length < rounds.length ? 'Other rounds' : 'Rounds', others, folded => String(folded.length));

  const track = view?.track;
  return {
    name: (view ? view.title || view.key : title) || 'Untitled board',
    state: view ? { id: view.view, text: stateWord(view) } : null,
    step: !track ? '' : track.current ? `Step ${track.current.n} of ${track.count}` : 'All steps done',
    front: view ? frontHref(view.key) : null,
    groups,
  };
}

/** `board`'s own rounds as `missionPages` gives them, read from the board itself: the outline
 * and the list of rounds of a saved board. */
export function boardPages(board) {
  const questions = questionBlocks(board);
  const summary = {
    id: board.id,
    rounds: roundFacts(board.rounds, board.blocks, questions, board.session),
    blocks: questions.map(q => ({ round: q.round, id: q.id, widget: q.widget, action: q.action, options: q.options || [] })),
    answers: board.answers || {},
  };
  return missionPages({ boards: [{ id: board.id }] }, [summary]);
}

const icon = (paths, size = 16) => strokeIcon(paths, size);
const LIST = '<path d="M9 6.5h11M9 12h11M9 17.5h11M4.6 6.5h.1M4.6 12h.1M4.6 17.5h.1"/>';
/** The mark of the front page and of each group. */
export const ICONS = {
  front: icon('<path d="M4 11l8-6.5 8 6.5M6.5 9.5V19h11V9.5"/>'),
  go: pageMark('go'),
  landing: pageMark('landing'),
  pictures: icon('<rect x="4" y="5" width="16" height="14" rx="3"/><circle cx="9" cy="10" r="1.4"/><path d="M5 17l4.5-4 3 2.5L16 12l4 4"/>'),
  questions: icon('<path d="M9 9a3 3 0 1 1 4.6 2.5c-1 .7-1.6 1.2-1.6 2.5M12 17.6v.1"/>'),
  others: icon(LIST),
};
const CHEVRON = icon('<path d="M9.5 6l6 6-6 6"/>', 15);

/** A page's mark and its name, for the header of a round only read as one. */
export function namedMark(page) {
  return `<span class="page-mark" data-page="${page}"><span class="page-mark-icon">${ICONS[page]}</span>${page === 'go' ? 'Go page' : 'Landing'}</span>`;
}

/** The outline's content: its `nav`, or an empty string for a null `model`. `board` and
 * `round` name the entry on screen, or `front` says the front page is; an entry of `board`
 * links by its fragment alone, so it works on a page opened from disk. A picture links to
 * itself (src/picture-link.mjs). */
export function outlineMarkup(model, { board = null, round = null, front = false } = {}) {
  if (!model) return '';
  const here = r => r.board === board;
  const current = r => here(r) && r.n === round;
  const href = r => (here(r) ? `#round:${r.n}` : r.href);
  const marks = r => `${current(r) ? ' is-current' : ''}${r.waiting ? ' is-waiting' : ''}`;
  const at = r => ` data-board="${esc(r.board)}" data-round="${r.n}"`;
  const hint = r => ` title="${esc(`Round ${r.n}${r.title ? ` · ${r.title}` : ''}`)}"`;
  const aria = r => (current(r) ? ' aria-current="page"' : '');
  const says = r => (r.waiting ? '<span class="outline-said">, waits on you</span>' : '');
  // Only the board on screen can show a round without a load, so only its parts are drawn. A
  // round only read as a go page or a landing was posted before pages named their parts.
  const parts = r => (here(r) && (r.named || !r.page) && r.parts.length
    ? `<ul class="outline-parts">${r.parts.map(p => `<li><button type="button" class="outline-part" data-outline-part="${esc(p)}" title="${esc(p)}"><span class="outline-label">${esc(p)}</span></button></li>`).join('')}</ul>`
    : '');
  const entry = e => `<li><a class="outline-entry${marks(e.round)}" href="${esc(href(e.round))}"${at(e.round)}${hint(e.round)}${aria(e.round)}><span class="outline-label">${esc(e.label)}${says(e.round)}</span><small>${esc(e.note)}</small></a>${parts(e.round)}${e.later?.length ? list(e.later, 'outline-later') : ''}</li>`;
  const list = (entries, cls) => (entries.length ? `<ul class="${cls}">${entries.map(entry).join('')}</ul>` : '');
  const picture = p => {
    const link = `${here(p.round) ? '' : `/b/${p.round.board}`}${pictureFragment(p.round.n, p)}`;
    return `<li><a class="outline-entry outline-picture" href="${esc(link)}"${at(p.round)} data-picture="${esc(pictureKey(p))}" title="${esc(`${p.name} · ${shortTitle(p.round)}`)}"><span class="outline-label">${esc(p.name)}</span>${p.note ? `<small>${esc(p.note)}</small>` : ''}</a></li>`;
  };

  const group = g => {
    const own = g.entry ? parts(g.entry) : '';
    const kids = own + list(g.entries, 'outline-entries') + (g.pictures.length ? `<ul class="outline-entries">${g.pictures.map(picture).join('')}</ul>` : '');
    const to = g.entry || g.to;
    const row = `${at(to)}${g.entry ? `${hint(to)}${aria(to)}` : ` title="${esc(g.label)}"`}`;
    // Only the page on screen lists its parts, so a group holding nothing else has something
    // to open only while its page is that one.
    const only = own && !g.entries.length ? ' only-parts' : '';
    const rounds = [g.entry, ...[...g.waiting, ...g.entries].flatMap(e => [e, ...(e.later || [])]).map(e => e.round)].filter(Boolean);
    const stands = `${rounds.some(current) ? ' is-open' : ''}${rounds.some(r => r.waiting) ? ' has-waiting' : ''}`;
    return `<div class="outline-group${only}${stands}" data-group="${g.id}"><div class="outline-row"><a class="outline-item${g.entry ? ` outline-entry-row${marks(g.entry)}` : ''}" href="${esc(href(to))}"${row}><span class="outline-icon">${ICONS[g.id]}</span><span class="outline-label">${esc(g.label)}${g.entry ? says(g.entry) : ''}</span><small>${esc(g.note)}</small></a>${kids ? `<button type="button" class="outline-fold" aria-expanded="${rounds.some(current)}" aria-label="${esc(g.label)}: open or close">${CHEVRON}</button>` : ''}</div>${list(g.waiting, 'outline-waiting')}${kids ? `<div class="outline-kids">${kids}</div>` : ''}</div>`;
  };

  const state = model.state?.text
    ? `<span class="outline-state" data-state="${esc(model.state.id)}">${esc(model.state.text)}${model.step ? `<em>${esc(model.step)}</em>` : ''}</span>`
    : '';
  const frontRow = model.front
    ? `<div class="outline-group" data-group="front"><div class="outline-row"><a class="outline-item${front ? ' is-current' : ''}" href="${esc(model.front)}" title="Front page"${front ? ' aria-current="page"' : ''}><span class="outline-icon">${ICONS.front}</span><span class="outline-label">Front page</span></a></div></div>`
    : '';
  return `<nav class="outline-nav" aria-label="Pages"><a class="outline-home" href="/" title="Back to Flow">${markSvg(26)}<span class="outline-label">Back to Flow</span></a><div class="outline-head"><b title="${esc(model.name)}">${esc(model.name)}</b>${state}</div><div class="outline-list">${frontRow}${model.groups.map(group).join('')}</div></nav>`;
}

/** The outline's place in a page, first in its frame, holding `markup` (`outlineMarkup`), an
 * empty string included: the board's second round arrives on a page drawn without one. */
export function outlineShell(markup) {
  return `<aside class="outline" aria-label="Outline">${markup}<button type="button" class="outline-shrink" aria-label="Shrink the outline" title="Shrink the outline">${icon('<path d="M14.5 6l-6 6 6 6"/>', 17)}<span class="outline-label">Shrink</span></button></aside><div class="outline-shade"></div>`;
}

/** The button that opens the drawer, drawn under `OUTLINE_BESIDE_PX` alone. */
export const OUTLINE_BUTTON = `<button type="button" class="outline-open" aria-label="Outline" title="Outline" aria-expanded="false">${icon(LIST, 15)}<span class="outline-open-word">Outline</span></button>`;

/** Run in the head, so a page the reader keeps shrunk is never drawn wide first. A file has
 * no storage (src/theme.mjs). */
export const outlineBootScript = `(function () {
  try {
    if (location.protocol !== 'file:' && window.localStorage.getItem('${OUTLINE_KEY}') === 'slim') document.documentElement.setAttribute('data-outline', 'slim');
  } catch (e) { /* storage off: it opens wide */ }
})();`;

/** The outline's script. `opts`:
 *
 * - `keys`, `beside`: `{ slim, groups }`, the storage keys, and `OUTLINE_BESIDE_PX`;
 * - `kept`: the page has the browser's storage; `url`: where `refresh` reads the markup again
 *   (GET, the `outlineMarkup`, then a board's list of rounds, or an empty body), with `oneAtATime` (src/one-at-a-time.mjs) for
 *   it, null on a page that hands it to `take`;
 * - `board`, `go(n, picture)`: the board on screen and how it shows its round `n`, at the
 *   `picture` pressed there (`pictureKey`); neither on a page that is no board;
 * - `leaving(a)`: the entry `a`, of another board, was pressed and the browser is about to follow it;
 * - `rounds(list)`: takes the list of rounds that came with the outline (src/rounds-list.mjs),
 *   null where none did; not on a page that has no such list;
 * - `spots()`: the parts of the page on screen that can be placed now, in order,
 *   `[{ name, top, go }]`, `top` in window coordinates and `go()` bringing it under the header,
 *   what it sits in opened, or `{ name, show }` for one on a step of the page that is not on
 *   screen, which `show()` brings there; `clear()`: how far under the window's top a part lands;
 * - `resized()`: the page's own width moved.
 *
 * Answers `show(n, waits)`, the page now shows round `n`, `waits(n)` whether one of its rounds
 * waits by the page's own account; `refresh()`, read it again;
 * `take(markup)`, draw what was read; `shrink(on)`, the page on
 * screen wants the room (or no longer does), which leaves the reader's kept choice alone;
 * `placed()`, the parts on screen moved; and `stepped()`, the reader went to another step of a
 * page that asks. */
export function makeOutline(opts) {
  var aside = document.querySelector('aside.outline');
  var shade = document.querySelector('div.outline-shade');
  var opener = document.querySelector('button.outline-open');
  var shrinker = aside && aside.querySelector('button.outline-shrink');
  var root = document.documentElement;
  var stored = opts.kept;
  var current = null;
  var waits = null;
  var asked = false;
  var kept = {};
  // The group holding the page on screen, open whatever is kept until it is closed there.
  var hereGroup = null;
  var hereShut = false;
  var wanted = null;
  var drawn = null;

  function all(sel, from) { return Array.prototype.slice.call((from || aside).querySelectorAll(sel)); }
  function read(key) { try { return stored ? window.localStorage.getItem(key) : null; } catch (e) { return null; } }
  // The reader's own choice alone: a page that wants the room is drawn shrunk as served.
  var slim = read(opts.keys.slim) === 'slim';
  function keep(key, value) {
    try {
      if (!stored) return;
      if (value) window.localStorage.setItem(key, value);
      else window.localStorage.removeItem(key);
    } catch (e) { /* storage off: the choice lasts as long as the page */ }
  }
  try { kept = JSON.parse(read(opts.keys.groups) || '{}') || {}; } catch (e) { kept = {}; }

  function plain(name) { return String(name).replace(/\s+/g, ' ').trim().slice(0, 120); }

  function drawSlim() {
    var on = slim || asked;
    if (on) root.setAttribute('data-outline', 'slim');
    else root.removeAttribute('data-outline');
    if (!shrinker) return;
    var says = on ? 'Widen the outline' : 'Shrink the outline';
    shrinker.setAttribute('aria-label', says);
    shrinker.setAttribute('title', says);
  }

  function groupOf(el) { return el ? el.closest('.outline-group') : null; }

  /** Marks the round on screen, what waits and which groups stand open, in `from`: the
   * outline, or markup about to become it. */
  function mark(from) {
    all('a[data-round]', from).forEach(function (a) {
      if (a.getAttribute('data-board') !== opts.board) return;
      var n = Number(a.getAttribute('data-round'));
      if (a.hasAttribute('data-picture')) return;
      var isEntry = a.classList.contains('outline-entry') || a.classList.contains('outline-entry-row');
      if (!isEntry) return;
      a.classList.toggle('is-current', n === current);
      if (n === current) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
      if (waits) a.classList.toggle('is-waiting', waits(n));
    });
    var held = groupOf(all('a.is-current', from)[0]);
    var id = held ? held.getAttribute('data-group') : null;
    if (id !== hereGroup) { hereGroup = id; hereShut = false; }
    all('.outline-group', from).forEach(function (g) {
      var key = g.getAttribute('data-group');
      var open = key === hereGroup ? !hereShut : kept[key] === true;
      g.classList.toggle('is-open', open);
      g.classList.toggle('has-waiting', all('.is-waiting', g).length > 0);
      var fold = g.querySelector('button.outline-fold');
      if (fold) { fold.setAttribute('aria-expanded', open ? 'true' : 'false'); fold.disabled = false; }
    });
    all('button.outline-part', from).forEach(function (b) { b.disabled = false; });
    if (from === aside && opener) opener.classList.toggle('has-waiting', all('.is-waiting:not(.is-current)').length > 0);
  }

  function toggleGroup(g) {
    var key = g.getAttribute('data-group');
    var open = !g.classList.contains('is-open');
    if (key === hereGroup) hereShut = !open;
    kept[key] = open;
    keep(opts.keys.groups, JSON.stringify(kept));
    mark(aside);
    spy();
  }

  /** What scrolls: the rows between the head and the Shrink button, which stand still. */
  function rows() { return aside.querySelector('.outline-list'); }

  function inSight(el) {
    var list = el && rows();
    if (!list) return;
    var room = list.getBoundingClientRect();
    var at = el.getBoundingClientRect();
    if (at.top < room.top) list.scrollTop -= room.top - at.top + 8;
    else if (at.bottom > room.bottom) list.scrollTop += at.bottom - room.bottom + 8;
  }

  // --- the parts of the page on screen ---

  function partButtons() {
    var here = all('a.is-current')[0];
    if (!here) return [];
    var row = here.classList.contains('outline-entry-row');
    var holder = row ? groupOf(here).querySelector('.outline-kids') : here.parentElement;
    var list = holder && holder.querySelector('ul.outline-parts');
    // A brief under this one carries a list of its own, never this page's.
    return list && list.parentElement === holder ? all('button.outline-part', list) : [];
  }

  function spy() {
    var buttons = partButtons();
    if (!buttons.length) return;
    var line = opts.clear() + 52;
    var on = null;
    var spots = opts.spots().filter(function (s) { return !s.show; });
    spots.forEach(function (s) { if (s.top <= line) on = plain(s.name); });
    // Under a page's own head the first part is the one in view, though it has yet to reach the line.
    if (on === null && spots.length && spots[0].top < window.innerHeight) on = plain(spots[0].name);
    var end = window.innerHeight + window.pageYOffset >= root.scrollHeight - 4;
    if (end && window.pageYOffset > 0 && spots.length) on = plain(spots[spots.length - 1].name);
    buttons.forEach(function (b) {
      var is = plain(b.getAttribute('data-outline-part')) === on;
      b.classList.toggle('is-on', is);
      if (is) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
  }

  /** Goes to part `name`; a page still loading is gone to once it says where the part is. */
  function toPart(name) {
    function find() { return opts.spots().filter(function (s) { return plain(s.name) === name; })[0]; }
    var spot = find();
    if (spot && spot.show) { spot.show(); spy(); spot = find(); }
    wanted = spot ? null : name;
    if (spot) spot.go();
  }

  function placed() {
    if (wanted) toPart(wanted);
    spy();
  }

  function stepped() {
    wanted = null;
    spy();
  }

  // --- the drawer ---

  function drawerOpen() { return aside.classList.contains('is-drawn'); }

  function draw(on) {
    if (on === drawerOpen()) return;
    aside.classList.toggle('is-drawn', on);
    if (opener) opener.setAttribute('aria-expanded', on ? 'true' : 'false');
    Array.prototype.slice.call(aside.parentElement.children).forEach(function (el) {
      if (el === aside || el === shade) return;
      if (on) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    });
    if (on) {
      aside.setAttribute('role', 'dialog');
      aside.setAttribute('aria-modal', 'true');
      var first = all('a.is-current')[0] || all('a')[0];
      if (first) { first.focus({ preventScroll: true }); inSight(first); }
    } else {
      aside.removeAttribute('role');
      aside.removeAttribute('aria-modal');
      if (opener) opener.focus({ preventScroll: true });
    }
  }

  function shown(el) { return !el.getClientRects || el.getClientRects().length > 0; }

  // --- reading it again ---

  /** Takes on `text`, the markup as the daemon draws it now, keeping where the reader is in
   * it: the scroll, the focus and what stands open. */
  function take(text) {
    if (!aside || text === drawn) return;
    drawn = text;
    var wrap = document.createElement('div');
    wrap.innerHTML = text;
    if (opts.rounds) opts.rounds(wrap.querySelector('div.rounds-list'));
    var fresh = wrap.querySelector('nav.outline-nav');
    var old = aside.querySelector('nav.outline-nav');
    var had = document.body.classList.contains('has-outline');
    var at = document.activeElement;
    var focus = old && at && at.closest && at.closest('nav.outline-nav') === old ? focusKey(at) : null;
    var scrolled = old ? rows().scrollTop : 0;
    if (fresh) mark(fresh);
    if (old && fresh) old.replaceWith(fresh);
    else if (old) old.replaceWith();
    else if (fresh) aside.insertBefore(fresh, aside.firstChild);
    if (fresh) rows().scrollTop = scrolled;
    document.body.classList.toggle('has-outline', !!fresh);
    if (!fresh && drawerOpen()) draw(false);
    if (focus) {
      var heir = all('a, button').filter(function (el) { return focusKey(el) === focus; })[0] || all('a.is-current')[0];
      if (heir) heir.focus({ preventScroll: true });
    }
    mark(aside);
    spy();
    if (had !== !!fresh) opts.resized();
  }

  function focusKey(el) {
    var g = groupOf(el);
    return [el.className.replace(/ ?(is|has)-\w+/g, ''), g ? g.getAttribute('data-group') : '', el.getAttribute('data-board'),
      el.getAttribute('data-round'), el.getAttribute('data-picture'), el.getAttribute('data-outline-part')].join('|');
  }

  var reading = false;
  var refresh = !aside || !opts.url ? function () {} : opts.oneAtATime(function () {
    reading = true;
    return fetch(opts.url).then(function (r) {
      if (!r.ok) throw new Error('outline read failed: ' + r.status);
      return r.text();
    }).then(take).finally(function () { reading = false; });
  });

  function show(n, waiting) {
    if (!aside) return;
    var moved = n !== current;
    current = n;
    waits = waiting || null;
    if (moved) wanted = null;
    mark(aside);
    if (moved) inSight(all('a.is-current')[0]);
    spy();
  }

  function shrink(on) {
    if (asked === !!on) return;
    asked = !!on;
    var was = root.getAttribute('data-outline');
    drawSlim();
    if (was !== root.getAttribute('data-outline')) opts.resized();
  }

  if (aside) {
    drawSlim();
    [shrinker, opener].forEach(function (b) { if (b) b.disabled = false; });
    if (shrinker) shrinker.addEventListener('click', function () {
      slim = !(slim || asked);
      asked = false;
      keep(opts.keys.slim, slim ? 'slim' : null);
      drawSlim();
      opts.resized();
    });
    aside.addEventListener('click', function (ev) {
      var hit = ev.target && ev.target.closest ? ev.target.closest('button.outline-fold, button.outline-part, a[data-round]') : null;
      if (!hit) return;
      if (hit.classList.contains('outline-fold')) { toggleGroup(groupOf(hit)); return; }
      if (hit.classList.contains('outline-part')) {
        if (drawerOpen()) draw(false);
        toPart(plain(hit.getAttribute('data-outline-part')));
        return;
      }
      if (!opts.go || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button > 0) return;
      if (hit.getAttribute('data-board') !== opts.board) { opts.leaving(hit); return; }
      ev.preventDefault();
      if (drawerOpen()) draw(false);
      opts.go(Number(hit.getAttribute('data-round')), hit.getAttribute('data-picture'));
    });
    if (opener) opener.addEventListener('click', function () { draw(!drawerOpen()); });
    if (shade) shade.addEventListener('click', function () { draw(false); });
    document.addEventListener('keydown', function (ev) {
      if (!drawerOpen()) return;
      if (ev.key === 'Escape') { ev.preventDefault(); draw(false); return; }
      if (ev.key !== 'Tab') return;
      var stops = all('a, button').filter(shown);
      var at = stops.indexOf(document.activeElement);
      var out = ev.shiftKey ? at <= 0 : at === -1 || at === stops.length - 1;
      if (!out || !stops.length) return;
      ev.preventDefault();
      stops[ev.shiftKey ? stops.length - 1 : 0].focus();
    });
    var beside = window.matchMedia ? window.matchMedia('(min-width: ' + opts.beside + 'px)') : null;
    if (beside && beside.addEventListener) beside.addEventListener('change', function () { if (beside.matches) draw(false); });
    var due = false;
    var later = function () {
      if (due) return;
      due = true;
      var run = function () { due = false; spy(); };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else run();
    };
    window.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
  }

  // A read still out may bring what was drawn before this, so another follows it.
  function hand(text) {
    if (reading) refresh();
    take(text);
  }

  return { show: show, refresh: refresh, take: hand, shrink: shrink, placed: placed, stepped: stepped };
}
