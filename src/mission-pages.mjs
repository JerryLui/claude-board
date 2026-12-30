// What a round holds that a reader looks for by name, and every such page of a mission:
// the one place go pages, landings, pictures and parts are read from stored rounds. Pure:
// the store summarizes each board through `roundFacts`, and every view over a mission's
// rounds reads `missionPages`.

import { owedRounds, roundIsAwaitedOpen, roundWantsAnswer } from './badge.mjs';
import { pictureFragment } from './picture-link.mjs';
import { nameOfRound } from './round-name.mjs';
import { stageMarks } from './stage-marks.mjs';

const FENCED_GRAPH = /<pre class="mermaid">/g;

/** The pictures and parts of one round's top-level `blocks`, in display order, `named` whether
 * its post named it a go page or a landing (`nameOfRound`).
 *
 * A picture is `{ name, block }`, `block` the id of the block holding it: a diagram, a
 * rendered option or compare side, a question's `today`, a titled stage beside a question or
 * on its own, but not one that is the page itself (a named round's, one marking
 * parts); or `{ name, block, at }`, the screen `at` of a strip, the figure or loose graph `at`
 * of a stage or the graph `at` drawn in a text, from 1. One nobody named is numbered by what
 * it is ("Graph 2"), and a name the round already has takes a number too ("Today 2"). A part
 * is a name: a stage's own parts, or the title of a block that is no stage. */
function roundContents(blocks, named) {
  const pictures = [];
  const parts = [];
  const unnamed = { Graph: 0, Picture: 0 };
  const taken = new Set();
  const add = (name, block, at) => {
    let own = name;
    for (let i = 2; taken.has(own); i += 1) own = `${name} ${i}`;
    taken.add(own);
    pictures.push({ name: own, block, ...(at ? { at } : {}) });
  };
  const numbered = kind => `${kind} ${unnamed[kind] += 1}`;
  const drawn = (b, name) => {
    if (!b) return;
    if (b.kind !== 'html' && b.kind !== 'mermaid') return visit(b, false);
    add(name || b.title || numbered(b.kind === 'mermaid' ? 'Graph' : 'Picture'), b.id);
  };
  const visit = (b, topLevel) => {
    if (!b) return;
    if (b.kind === 'mermaid') drawn(b);
    if (b.kind === 'html') {
      const names = stageMarks(b);
      if (topLevel) parts.push(...names.parts.map(p => p.name));
      const whole = b.title && !(topLevel && (named || names.parts.length));
      if (whole) add(b.title, b.id);
      names.figures.forEach((f, i) => { if (!whole || f.name !== b.title) add(f.name || numbered('Graph'), b.id, i + 1); });
    }
    if (b.kind === 'markdown') (String(b.html || '').match(FENCED_GRAPH) || []).forEach((_, i) => add(numbered('Graph'), b.id, i + 1));
    if (b.kind === 'strip') (b.shots || []).forEach((s, i) => add(s.title, b.id, i + 1));
    if (b.kind === 'question') {
      for (const c of b.context || []) visit(c, false);
      for (const o of b.options || []) drawn(o?.block, o?.label);
      drawn(b.today, 'Today');
    }
    if (b.kind === 'compare') {
      for (const side of [b.left, b.right]) drawn(side?.block, [b.title, side?.label].filter(Boolean).join(': '));
    }
  };
  for (const b of blocks) {
    if (b.kind !== 'html' && b.title) parts.push(b.title);
    try {
      visit(b, true);
    } catch {
      // A hand-edited block this cannot walk names nothing; its board still lists.
    }
  }
  return { pictures, parts: [...new Set(parts)] };
}

/** Each of `rounds` as stored, with what a reader finds it by: `page` and `named`
 * (`nameOfRound`), `pictures` and `parts` (`roundContents`), and how it stands: `open` until
 * it is sent or abandoned, `answered` once sent, `waiting` while it still wants an answer
 * (`roundWantsAnswer`), `owed` while that answer is owed (`owedRounds`): a round its session
 * has asked past waits and is not owed. `questions` are the board's, flattened, and `session`
 * its first poster. */
export function roundFacts(rounds, blocks, questions, session) {
  const owed = new Set(owedRounds({ board: { rounds, session }, questions }));
  const byRound = new Map(rounds.map(r => [r.n, []]));
  for (const b of Array.isArray(blocks) ? blocks : []) byRound.get(b?.round)?.push(b);
  return rounds.map(r => {
    const name = nameOfRound(r, questions);
    return {
      ...r,
      ...name,
      open: r.status === 'open',
      answered: r.status === 'sent',
      waiting: roundWantsAnswer(r, questions),
      owed: owed.has(r),
      ...roundContents(byRound.get(r.n), name.named),
    };
  });
}

/** Whether the PM said yes to a landing round: a merge question answered by its option 0. */
const mergeSaid = (board, round) => round.answered && board.blocks.some(q =>
  q.round === round.n && q.action === 'merge' && q.options.length > 0 && board.answers[q.id]?.choice === q.options[0].label);

/** What question `q` of `board` was answered, for a reader to word: `{ widget, status, choice,
 * noted }`, `noted` where something was written or pasted beside the pick. */
function answerTo(q, board) {
  const { status, choice = null, note, images } = board.answers[q.id] ?? {};
  return { widget: q.widget, status: status ?? (choice === null ? 'unanswered' : 'answered'), choice, noted: Boolean(String(note ?? '').trim() || images) };
}

/** The `work` a landing's title names, and the `number` its brief has there, NaN without one:
 * what stands before "landing brief", else before the first colon. '' names no work. */
function landingTitle(title) {
  const [, before, number] = /^(.*)\blanding brief\b(?: (\d+))?/i.exec(title || '') || [];
  const work = before ?? /^([^:]{1,80}):\s/.exec(title || '')?.[1] ?? '';
  return { work: work.replace(/[\s:,]+$/, '').trim(), number: Number(number) };
}

/** Numbers landing rounds, oldest first: `landing` counts the mission's landings, `brief`
 * the briefs of that one, `work` what its title names (`landingTitle`). A brief is a later one
 * of the landing before it when its title numbers it so ("landing brief 2") or that landing
 * never got its yes; a title about other work starts its own. */
function numberLandings(found) {
  const landings = [];
  return found.map(({ entry, merged }) => {
    const { work, number } = landingTitle(entry.title);
    const key = work.toLowerCase();
    let landing = landings.findLast(l => !key || !l.key || l.key === key);
    if (!landing || !(number > 1 || !landing.merged)) {
      landing = { n: landings.length + 1, key, briefs: 0, merged: false };
      landings.push(landing);
    }
    landing.briefs += 1;
    landing.merged ||= merged;
    return Object.assign(entry, { landing: landing.n, brief: landing.briefs, work });
  });
}

/** Every page of `mission`, read from the board `summaries` handed in, which `boardSummaries`
 * makes and which may hold any other board too: `{ go, landings, landingCount, pictures,
 * questions, rounds }`.
 *
 * `rounds` is each round of each board the mission links, once, in the order they were
 * posted: `{ board, n, href, title, postedAt, sentAt, page, named, open, answered, waiting,
 * owed, awaited, closed, discussed, asks, asked, pictures, parts }`, `awaited` while an agent
 * still waits on it, `closed` once its session closed it unsent, `discussed` where it was sent
 * to be talked over in chat, and `asked` each of its questions as answered (`answerTo`), in
 * order. The rest pick from it: `go` its newest go page or null,
 * `landings` every brief of its landings, oldest first, with `landing`, `brief` and `work`
 * (`numberLandings`), so the last is the latest, `landingCount` how many landings those briefs
 * are of, `questions` the rounds that ask and are neither, and `pictures` every picture with
 * the `board` and `n` of its round and an `href` that shows the picture itself
 * (src/picture-link.mjs). A board linked to no mission reads the same way as
 * `{ boards: [{ id }] }`. */
export function missionPages(mission, summaries) {
  const stored = new Map(summaries.map(s => [s.id, s]));
  const boards = [...new Set((mission.boards || []).map(b => b.id))].map(id => stored.get(id)).filter(Boolean);
  const found = boards.flatMap(board => board.rounds.map(r => {
    const asked = board.blocks.filter(q => q.round === r.n);
    return {
      merged: mergeSaid(board, r),
      entry: {
        board: board.id,
        n: r.n,
        href: `/b/${board.id}#round:${r.n}`,
        title: r.title,
        postedAt: r.postedAt,
        sentAt: r.sentAt,
        page: r.page,
        named: r.named,
        open: r.open,
        answered: r.answered,
        waiting: r.waiting,
        owed: r.owed,
        awaited: roundIsAwaitedOpen(r),
        closed: r.status === 'abandoned',
        discussed: r.answered && r.action === 'discuss',
        asks: asked.length > 0,
        asked: asked.map(q => answerTo(q, board)),
        pictures: r.pictures,
        parts: r.parts,
      },
    };
  })).sort((a, b) => Date.parse(a.entry.postedAt) - Date.parse(b.entry.postedAt));
  const rounds = found.map(f => f.entry);
  const landings = numberLandings(found.filter(f => f.entry.page === 'landing'));
  return {
    go: rounds.findLast(r => r.page === 'go') ?? null,
    landings,
    landingCount: new Set(landings.map(r => r.landing)).size,
    pictures: rounds.flatMap(({ board, n, pictures }) => pictures.map(p => ({ ...p, board, n, href: `/b/${board}${pictureFragment(n, p)}` }))),
    questions: rounds.filter(r => r.asks && !r.page),
    rounds,
  };
}

/** The round opening `view` goes to: of its `pages` (`missionPages`), the owed one that has
 * waited longest on the PM, or null while the mission does not wait on a round. */
export function openingRound(view, pages) {
  return view.view === 'needs-you' ? pages.rounds.find(r => r.owed) ?? null : null;
}
