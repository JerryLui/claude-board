// Where a mission with no steps stands: four named marks, Questions, Go page, Build and
// Landing, read from its stored phase, its phase history and its rounds. Pure: the missions
// overview carries the marks to Flow (src/missions-cache.mjs) and a mission's front page
// reads them from here.

const NAMES = ['Questions', 'Go page', 'Build', 'Landing'];
const LIT_BY_PHASE = { direct: 2, landing: 3 };

/** Whether `view` went straight to its build: its history starts at its creation and holds
 * no grill. A history past its cap has lost its start, which then reads as a grill. */
function beganAtBuild(view) {
  const history = view.history || [];
  return view.phase !== 'grill' && history.length > 0 && history[0].at === view.createdAt && history.every(h => h.phase !== 'grill');
}

/** `view`'s marks in order, each `{ name, state }`, `state` one of `done`, `lit` and
 * `to-come`. The lit one follows the stored phase; within the grill it is Go page while the
 * latest of `pages.rounds` (`missionPages`, src/mission-pages.mjs) is one. A mission that
 * began at its build has the last two alone. */
export function missionMarks(view, pages) {
  const lit = LIT_BY_PHASE[view.phase] ?? (pages.rounds.at(-1)?.page === 'go' ? 1 : 0);
  return NAMES
    .map((name, i) => ({ name, state: i < lit ? 'done' : i === lit ? 'lit' : 'to-come' }))
    .slice(beganAtBuild(view) ? 2 : 0);
}
