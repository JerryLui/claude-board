// The Boards view's list: every mission on one line, open or finished, then every board
// outside a mission, and what a search finds among them. Pure: src/index-rows.mjs hands in
// what the store and the missions overview hold, for the page's first paint and every poll.

import path from 'node:path';
import { roundIsAwaited } from './badge.mjs';
import { missionPages } from './mission-pages.mjs';
import { missionEndedAt } from './store.mjs';
import { trackHref } from './track-bar.mjs';

const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = s => escHtml(s).replace(/"/g, '&quot;');

/** The last segment of a project path, or null without one. */
export function folderName(cwd) {
  if (!cwd) return null;
  return path.basename(cwd) || cwd;
}

/** A board's `updatedAt`, or '' (oldest) for a stored value that is no string. */
const stamp = b => (typeof b?.updatedAt === 'string' ? b.updatedAt : '');

const newestFirst = (a, b) => b.activeAt.localeCompare(a.activeAt);

const GROUPS = [
  { key: 'waiting', label: 'Waiting on you' },
  { key: 'open', label: 'Open missions' },
  { key: 'finished', label: 'Finished missions', order: (a, b) => (Date.parse(b.finishedAt) || 0) - (Date.parse(a.finishedAt) || 0) },
  { key: 'boards', label: 'Boards outside a mission' },
];

const STATE_WORDS = { 'needs-you': 'Waits on you', working: 'Working', waiting: 'Waiting', queued: 'Queued', parked: 'Parked', stalled: 'Stalled' };

function finishedAt(m) {
  const ended = missionEndedAt(m);
  return (m.state === 'released' && m.releasedAt) || (Number.isFinite(ended) ? new Date(ended).toISOString() : m.updatedAt);
}

/** Mission `m`'s line. `view` is its entry in the overview Flow draws, so a mission is
 * finished here exactly when Flow leaves it out: no entry, or one that reads released. */
function missionLine(m, view, boards) {
  const finished = !view || view.view === 'released';
  const { go, landings, rounds } = missionPages(m, boards);
  const waiting = finished ? null : view.waiting;
  const owed = waiting && rounds.find(r => r.board === waiting.board && r.n === waiting.round);
  return {
    kind: 'mission',
    group: finished ? 'finished' : view.view === 'needs-you' ? 'waiting' : 'open',
    key: m.key,
    title: m.title || m.key,
    href: owed ? owed.href : trackHref(m.key),
    state: finished ? 'finished' : view.view,
    finishedAt: finished ? finishedAt(m) : null,
    activeAt: boards.reduce((max, b) => (stamp(b) > max ? stamp(b) : max), '') || String(m.updatedAt ?? ''),
    go,
    landing: landings.at(-1) ?? null,
    landings: landings.length,
    round: owed || rounds.at(-1) || null,
    boards: boards.map(b => b.id),
    names: [['Name', m.key], ['Folder', m.cwd], ...boards.flatMap(b => [['Folder', b.cwd], ['Session', b.thread]])],
  };
}

/** The line of a board outside any mission. `roundsLeft` counts the rounds still open with an
 * agent waiting on them; `live` is one or more. */
function boardLine(board) {
  const rounds = board.rounds || [];
  const roundsLeft = rounds.filter(r => r.status === 'open' && roundIsAwaited(board, r)).length;
  return {
    kind: 'board',
    group: roundsLeft ? 'waiting' : 'boards',
    boardId: board.id,
    thread: board.thread,
    cwd: board.cwd || null,
    title: board.title || '',
    roundsLeft,
    live: roundsLeft > 0,
    updatedAt: stamp(board),
    activeAt: stamp(board),
    rounds: rounds.length,
    boards: [board.id],
    names: [['Folder', board.cwd], ['Session', board.thread]],
  };
}

/** Every line of the Boards view, in display order: one a mission of `records`, however many
 * boards it links, and one a board of `summaries` that no mission links. `views` are the
 * missions the overview lists (`missionsOverview`). */
export function boardsLines({ records = [], views = [], summaries = [] }) {
  const byId = new Map(summaries.map(b => [b.id, b]));
  const viewOf = new Map(views.map(v => [v.key, v]));
  const linked = new Set();
  const lines = records.map(m => {
    const boards = [...new Set((m.boards || []).map(b => b.id))].map(id => byId.get(id)).filter(Boolean);
    for (const b of boards) linked.add(b.id);
    return missionLine(m, viewOf.get(m.key), boards);
  });
  for (const b of summaries) if (!linked.has(b.id)) lines.push(boardLine(b));
  return GROUPS.flatMap(g => lines.filter(l => l.group === g.key).sort(g.order || newestFirst));
}

const KIND_WORDS = { go: 'Go page', landing: 'Landing', round: 'Round', title: 'Board', question: 'Question', option: 'Option', answer: 'Answer', note: 'Note', comment: 'Comment' };

/** `line` as the search for `q` (lowercase) shows it, or null when nothing of it matches:
 * with `match`, what matched besides the title it already shows, `{ label, text, href?, at? }`,
 * and `named`, whether a name matched rather than something written on a board. A go page or a
 * landing is shown before another round's title, a name before text, the newest first. `hits`
 * are `searchBoards`' results on the line's boards, newest first. */
function found(line, hits, q) {
  const has = v => typeof v === 'string' && v.toLowerCase().includes(q);
  const titled = has(line.title);
  const others = hits.filter(h => h.text !== line.title);
  const of = (...kinds) => others.find(h => kinds.includes(h.kind));
  const page = of('go', 'landing') || of('round', 'title');
  const name = !titled && !page && line.names.find(([, v]) => has(v));
  const hit = page || (titled || name ? null : others[0]);
  if (!titled && !name && !hit) return null;
  const match = hit
    ? { label: KIND_WORDS[hit.kind], text: hit.text, href: `/b/${hit.boardId}${hit.round ? `#round:${hit.round}` : ''}`, at: hit.at }
    : name ? { label: name[0], text: name[1] } : null;
  return { ...line, match, named: titled || !!page || !!name };
}

function search(lines, hits, q) {
  const byBoard = new Map();
  hits.forEach((h, at) => {
    if (!byBoard.has(h.boardId)) byBoard.set(h.boardId, []);
    byBoard.get(h.boardId).push([at, h]);
  });
  const matched = lines.map(l => {
    const own = l.boards.flatMap(id => byBoard.get(id) || []).sort((a, b) => a[0] - b[0]).map(([, h]) => h);
    return found(l, own, q);
  }).filter(Boolean);
  return [...matched.filter(l => l.named), ...matched.filter(l => !l.named)];
}

const SHOWN_CHARS = 160;

/** `text` on one line, cut around the first `q` in it when it runs long. */
function excerpt(text, q) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= SHOWN_CHARS) return flat;
  const at = flat.toLowerCase().indexOf(q);
  const near = Math.max(0, at - 40);
  const space = flat.indexOf(' ', near);
  const from = near && space !== -1 && space < at ? space + 1 : near;
  const to = from + SHOWN_CHARS;
  return (from ? '…' : '') + flat.slice(from, to) + (to < flat.length ? '…' : '');
}

/** `text` escaped, the first `q` in it marked. */
function marked(text, q) {
  const s = String(text ?? '');
  const low = s.toLowerCase();
  const at = q && low.length === s.length ? low.indexOf(q) : -1;
  if (at === -1) return escHtml(s);
  return `${escHtml(s.slice(0, at))}<mark>${escHtml(s.slice(at, at + q.length))}</mark>${escHtml(s.slice(at + q.length))}`;
}

// Held, since making a formatter costs more than drawing a line.
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const DAY_AND_YEAR = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** An ISO time as the day a reader of this Mac calls it, its year only when it is not `now`'s. */
function dayOf(iso, now) {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return '';
  return (at.getFullYear() === new Date(now).getFullYear() ? DAY : DAY_AND_YEAR).format(at);
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z');
  } catch {
    return iso;
  }
}

const icon = body => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const FLAG = icon('<path d="M5 21V4M5 4.5c4-2.4 8 2.4 14 0v9.5c-6 2.4-10-2.4-14 0"/>');
const MERGE = icon('<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="13" r="2.5"/><path d="M6 7.5v9M6 8c0 4 4 5 9.5 5"/>');

function pageLink(page, entry, label, inside) {
  const said = entry.title ? `${label}: ${entry.title}` : label;
  return `<a class="line-page" data-page="${page}" href="${escAttr(entry.href)}" aria-label="${escAttr(said)}" title="${escAttr(said)}">${inside}</a>`;
}

/** What the search matched, under the title. A mission's line links it; a board's whole line
 * is that link already. */
function matchHtml(line, q, now) {
  const { label, text, href, at } = line.match;
  const day = at ? dayOf(at, now) : '';
  const said = `<b>${label}</b> <span class="line-match-text">${marked(excerpt(text, q), q)}</span>${day ? `<span class="line-day">${day}</span>` : ''}`;
  return href && line.kind === 'mission'
    ? `<a class="line-match" href="${escAttr(href)}">${said}</a>`
    : `<div class="line-match">${said}</div>`;
}

function missionHtml(line, q, now) {
  const { go, landing, landings, round } = line;
  const pages = [
    go && pageLink('go', go, 'Go page', FLAG),
    landing && pageLink('landing', landing, `Latest landing of ${landings}`, `${MERGE}<span>${landings}</span>`),
  ].filter(Boolean).join('');
  const day = line.finishedAt ? dayOf(line.finishedAt, now) : '';
  const state = line.state === 'finished'
    ? `Finished${day ? ` <time datetime="${escAttr(line.finishedAt)}">${day}</time>` : ''}`
    : STATE_WORDS[line.state] || escHtml(line.state);
  const sub = line.match ? matchHtml(line, q, now)
    : round?.title && round.title !== line.title
      ? `<div class="line-sub"><span class="line-round">${escHtml(round.title)}</span><span class="line-day">${dayOf(round.postedAt, now)}</span></div>` : '';
  return `
<div class="mission-line" data-mission="${escAttr(line.key)}" data-state="${escAttr(line.state)}">
  <div class="line-main"><a class="mission-line-title" href="${escAttr(line.href)}">${marked(line.title, q)}</a>${sub}</div>
  <div class="line-pages">${pages}</div>
  <div class="line-state">${state}</div>
</div>`;
}

/** A board's line, the whole of it one link: to the round the search matched, else to the
 * round still open (`#open-round`, which src/ui.mjs resolves: board content can mint a
 * per-round id of its own), else to the board. The session id tells apart two boards of one
 * title and folder. */
function boardHtml(line, q, now) {
  const folder = folderName(line.cwd);
  const cwd = escAttr(line.cwd);
  const href = line.match?.href || `/b/${line.boardId}${line.live ? '#open-round' : ''}`;
  const updated = escAttr(formatDate(line.updatedAt));
  const badge = line.live
    ? `<div class="thread-status"><span class="live-dot" aria-hidden="true"></span><span class="rounds-left-badge">${line.roundsLeft} round${line.roundsLeft === 1 ? '' : 's'} left</span></div>` : '';
  const facts = [
    line.title && folder ? `<div class="thread-path" title="${cwd}">${escHtml(folder)}</div>` : '',
    `<span class="thread-rounds">${line.rounds ? `${line.rounds} round${line.rounds === 1 ? '' : 's'}` : ''}</span>`,
    `<span class="thread-id">${escHtml(line.thread)}</span>`,
  ].join('');
  return `
<a class="thread-item${line.live ? ' live' : ''}" href="${escAttr(href)}" data-thread-id="${escAttr(line.thread)}" data-rounds-left="${line.roundsLeft}" data-live="${line.live}">
  <div class="line-main"><div class="thread-title"${!line.title && folder ? ` title="${cwd}"` : ''}>${marked(line.title || folder || '(untitled)', q)}</div>${line.match ? matchHtml(line, q, now) : ''}<div class="line-sub">${facts}</div></div>
  ${badge}
  <span class="thread-updated"><time class="rel-time" datetime="${escAttr(line.updatedAt)}" title="${updated}">${updated}</time></span>
</a>`;
}

/** The contents of `.thread-list`: `lines` in their groups, each under a head with its count,
 * an empty group left out; with a `query`, only what it finds, `hits` being `searchBoards`'
 * results for it. An empty store and an empty search say different things. */
export function renderBoardsList({ lines = [], query = '', hits = [], now = Date.now() } = {}) {
  const asked = query.trim();
  const q = asked.toLowerCase();
  const shown = q ? search(lines, hits, q) : lines;
  if (!shown.length) {
    return q
      ? `<p class="empty-state">Nothing matches “${escHtml(asked)}”.</p>`
      : '<p class="empty-state">No boards yet. Boards posted by a session will show up here.</p>';
  }
  return GROUPS.map(g => {
    const own = shown.filter(l => l.group === g.key);
    if (!own.length) return '';
    return `<div class="thread-group" data-group="${g.key}">
<h2 class="thread-group-head">${g.label}<span class="thread-group-count">${own.length}</span></h2>${own.map(l => (l.kind === 'mission' ? missionHtml : boardHtml)(l, q, now)).join('')}
</div>`;
  }).filter(Boolean).join('\n');
}
