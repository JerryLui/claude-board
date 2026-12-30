// The list of rounds: every round of every board of a work, newest first, each with what was
// answered on it. Drawn from the pages the outline is (`missionPages`), in one go with it, so
// the two never tell two stories. `roundsListModel` is pure; `roundsListMarkup` is the model
// drawn with one line marked as the round on screen.

import { strokeIcon } from './icon.mjs';
import { dayTeller, ICONS, shortTitle } from './outline.mjs';
import { esc } from './track-bar.mjs';

/** How many of a round's answers its line tells before "and N more". */
const ENTRIES_TOLD = 2;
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
 * `now` is the time a day's year is told against, as `outlineModel` takes it. `saved` is a board
 * opened from disk: nothing there is owed or waits. */
export function roundsListModel(pages, { now = null, saved = false } = {}) {
  const { rounds } = pages;
  if (rounds.length < 2) return null;
  const day = dayTeller(rounds, now);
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
  return `<div class="rounds-list" data-others="${model.others}" hidden><ol>${model.lines.map(line).join('')}</ol></div>`;
}
