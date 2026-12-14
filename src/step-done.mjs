// Whether a work's step is done, read off its record alone: what src/missions.mjs derives a
// step's reading from, and what src/store.mjs's prune reads to keep a work with a step still
// to do. A leaf, so the store can read it without importing the ledger that imports the store.

/** A PR as the work's list and its facts key it: `<repo>#<number>`. */
export const prKey = pr => `${pr.repo}#${pr.number}`;

/** A merge step naming a PR: its state is that PR's fact, never a session's word. */
export const factBound = step => step.kind === 'merge' && typeof step.pr === 'string';

/** The fact `m` holds for `step`'s PR, or null. */
export function stepFact(m, step) {
  return (m.prFacts || []).find(f => prKey(f) === step.pr) ?? null;
}

/** `step` is done: a merge step naming a PR once the session watcher's fact for it reads
 * merged, any other once its stored state is. */
export function stepDone(m, step) {
  return factBound(step) ? stepFact(m, step)?.state === 'merged' : step.state === 'done';
}

/** When the board first saw PR fact `fact` merged, or null while it reads otherwise: its
 * `mergedSeenAt`, else its `checkedAt`, a fact stored merged before that stamp existed being
 * one the board saw merged when it stored it. `recordPrFacts` stamps a held fact's time with
 * this, so a merge step's done time (`stepDoneAt`) never moves. */
export function mergedSeenAt(fact) {
  if (fact?.state !== 'merged') return null;
  return fact.mergedSeenAt ?? fact.checkedAt ?? null;
}

/** When `step` was done, or null: for a merge step naming a PR, the time the board first
 * saw its fact merged (`mergedSeenAt`). */
export function stepDoneAt(m, step) {
  if (!stepDone(m, step)) return null;
  if (!factBound(step)) return step.doneAt ?? null;
  return mergedSeenAt(stepFact(m, step));
}

/** `m` holds a step not done: open work, whatever else the record says. */
export function hasOpenStep(m) {
  return Array.isArray(m.steps) && m.steps.some(s => s && !stepDone(m, s));
}
