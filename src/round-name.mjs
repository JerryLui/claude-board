// What page a round is: a go page, a landing, or neither. Imported by the store and the
// daemon, and written to be spliced into a page's script by `.toString()`, so `nameOfRound`
// names nothing outside itself.

/** What a post can name its round. */
export const PAGE_NAMES = Object.freeze(['go', 'landing']);

/** `{ page, named }` for `round`: `page` is `'go'`, `'landing'` or null, `named` true only
 * where the post named it (`round.page`). An unnamed round is read from what it asks (a
 * question's `action`, wherever the question sits), then from the end of its title. `blocks`
 * may be the round's own or the whole board's. */
export function nameOfRound(round, blocks) {
  if (round.page === 'go' || round.page === 'landing') return { page: round.page, named: true };
  var actions = [];
  function visit(b) {
    if (!b) return;
    if (b.kind === 'question') {
      if (b.action) actions.push(b.action);
      (b.context || []).forEach(visit);
      (b.options || []).forEach(function (o) { visit(o && o.block); });
    }
    if (b.kind === 'compare') {
      visit(b.left && b.left.block);
      visit(b.right && b.right.block);
    }
  }
  (blocks || []).forEach(function (b) { if (b && b.round === round.n) visit(b); });
  var title = String(round.title || '').trim();
  var page = null;
  if (actions.indexOf('fire') !== -1) page = 'go';
  else if (actions.indexOf('merge') !== -1) page = 'landing';
  else if (/: (?:ready to build|building)$/i.test(title)) page = 'go';
  else if (/(?:^|\s)landing brief(?: \d+)?(?:, [^:]{1,60}| \([^()]{1,60}\))?$/i.test(title)) page = 'landing';
  return { page: page, named: false };
}
