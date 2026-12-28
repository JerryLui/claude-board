// Real-browser check for every page at every width: at 390, 820, 1288 and 1600px in the light
// and the dark theme, on a store holding a round of every kind, no page scrolls sideways, no
// control covers text or another control, every line of text reads at 4.5:1 on the pixels under
// it, a page kit's frames included, and the Tab key reaches everything a pointer can press, with
// the focus to be seen and on screen, and comes round. How each is measured:
// test/widths-audit.mjs.
//
// The narrower checks hold what a page has to look like where it is right (kit, question-page,
// full-size, outline, front-page, missions, strip); this one holds what no page may do.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand:
//
//   node test/browser-check-widths.mjs
//   CLAUDE_BOARD_WIDTHS_SHOTS=/tmp/shots node test/browser-check-widths.mjs   (and keep pictures)
//   CLAUDE_BOARD_WIDTHS_ONLY=landing node test/browser-check-widths.mjs       (pages so named, by comma)
//   CLAUDE_BOARD_WIDTHS_VIEW='820 light' node test/browser-check-widths.mjs    (that view alone; or several, by comma)
//   CLAUDE_BOARD_WIDTHS_PAGES=/tmp/pages node test/browser-check-widths.mjs   (each .json there,
//     a post's `{ title, blocks }`, as a page of its own: a builder's real output)

import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sessionToken } from '../src/secret.mjs';
import { renderListFromElsewherePage, renderSignInPage } from '../src/render.mjs';
import { writeBoard } from '../src/store.mjs';
import { buildSampleBoard } from '../examples/sample-board.mjs';
import { runMain, sleep } from './support.mjs';
import { guardRun, openPhone, openTab, postJson, pressKey, requireChrome, row, startScratchDaemon, withChrome } from './browser-support.mjs';
import { auditTab, followFrames, walkTab } from './widths-audit.mjs';
import { FRONT, seedFront } from './front-fixture.mjs';
import { seedTrackFixture } from './track-fixture.mjs';
import { goBlocks, landingBlocks } from './fixtures/kit-pages.mjs';

guardRun('browser-check-widths', { deadlineMs: 1800000 });

const SHOTS = process.env.CLAUDE_BOARD_WIDTHS_SHOTS || null;
const ONLY = process.env.CLAUDE_BOARD_WIDTHS_ONLY || '';
const PAGES = process.env.CLAUDE_BOARD_WIDTHS_PAGES || null;
const AT_ONCE = Number(process.env.CLAUDE_BOARD_WIDTHS_TABS) || 8;
const VIEWS = [390, 820, 1288, 1600].flatMap(width => ['light', 'dark'].map(theme => ({ width, height: width === 390 ? 844 : 900, theme })))
  .filter(v => `${v.width} ${v.theme}`.includes(process.env.CLAUDE_BOARD_WIDTHS_VIEW || '') || (process.env.CLAUDE_BOARD_WIDTHS_VIEW || '').split(',').includes(`${v.width} ${v.theme}`));

// --- the rounds ---------------------------------------------------------------------

const LONG = 'A book is late, then very late, then lost, and each step has its own letter. ';
const FLOW = 'flowchart LR\n  a[Search the shelf] --> b{Is it there?}\n  b -->|yes| c[Lend it]\n  b -->|no| d[Write a letter]\n  d --> a';
const mock = (name, height = 1500) => ({ kind: 'html', title: name, html: `<style>body{margin:0;font:16px system-ui;background:#f4f7fc;color:#16324a}main{padding:28px;min-height:${height}px}</style><main><h1>${name}</h1>${['Late', 'Lost', 'Found'].map(h => `<section data-part="${h}"><h2>${h}</h2><p>${LONG.repeat(4)}</p></section>`).join('')}</main>` });
const CODE = { kind: 'code', lang: 'js', title: 'The rule', text: `// Lost after thirty days.\nexport function lost(book, today = new Date()) {\n  const late = (today - book.due) / 86400000;\n  return late > 30 ? { state: 'lost', letter: "third" } : null; // else it is only late\n}\n${Array.from({ length: 30 }, (_, i) => `const day${i} = lost(shelf[${i}]);`).join('\n')}` };
const DIFF = { kind: 'code', lang: 'diff', title: 'What changed', text: '@@ -1,3 +1,3 @@\n const days = shelf.days();\n-if (days > 60) return lost(book);\n+if (days > 30) return lost(book);\n export default days;' };
const TEXT = { kind: 'markdown', title: 'What this is about', status: { label: 'Decided', tone: 'good' }, summary: 'One line on **what** it comes to.', text: `# The three cases\n\n${LONG.repeat(3)}See [the rule](https://example.com/rule) and \`shelf.days()\`.\n\n> A quote that somebody said about late books.\n\n1. First\n2. Second\n   - with a line under it\n\n| Case | After | Letter | Who reads the answers that come back |\n|---|---|---|---|\n| Late | 14 days | first | the desk |\n| Lost | 30 days | third | the keeper of the shelf |\n\n\`\`\`js\nconst letter = "third"; // sent by post\n\`\`\`\n\n- [x] Written\n- [ ] Sent\n`, details: 'More about it.', detailsLabel: 'Two more' };
const COMPARE = { kind: 'compare', title: 'Old beside new', left: { label: 'Before', block: mock('Old', 500) }, right: { label: 'After', block: CODE } };
const STRIP = { kind: 'strip', title: 'The screens', shots: [
  { title: 'The shelf', summary: 'A lost book is **set aside**.', after: mock('Shelf', 900), before: mock('Old shelf', 700) },
  { title: 'The desk with a longer name than the others have', after: mock('Desk', 700) }, { title: 'The door', after: mock('Door', 300) }] };
const ORDINARY = [TEXT, { kind: 'mermaid', title: 'The order of work', status: { label: 'Open', tone: 'warn' }, text: FLOW }, CODE, DIFF, { ...mock('A shelf plan'), status: { label: 'Refused', tone: 'bad' } }, COMPARE, STRIP,
  { kind: 'markdown', title: 'Next', status: { label: 'Later', tone: 'neutral' }, text: 'A last line.' }];
const ASKS = [
  { kind: 'markdown', title: 'What this is about', text: LONG.repeat(20) },
  { kind: 'question', prompt: 'Which shelf page should the library open on?', explainer: 'A borrower lands here from the **search**.', widget: 'choose-between-rendered-variants',
    options: [{ label: 'A. A list of rows', description: 'Every copy on a row of its own.', block: mock('Rows') }, { label: 'B. A wall of covers with a long name of its own', block: mock('Covers') }, { label: 'C. A diagram', block: { kind: 'mermaid', text: FLOW } }],
    today: { html: mock('Today').html } },
  { kind: 'question', prompt: 'When is a book lost?', widget: 'single', options: [{ label: 'After 30 days', description: 'As the city library does.' }, { label: 'The short call', preview: 'shelf.find(id)' }],
    context: [{ kind: 'markdown', text: `# The three cases\n\n${LONG.repeat(40)}` }, CODE, COMPARE] },
  { kind: 'question', prompt: `${LONG}Which reminders go out, to whom, and who reads the answers that come back?`, widget: 'multi', options: [{ label: 'After a week' }, { label: 'After a month', description: 'By letter.' }] },
  { kind: 'question', prompt: 'What comes first?', widget: 'rank', options: [{ label: 'The search' }, { label: 'The shelf' }, { label: 'The door' }] },
  { kind: 'question', prompt: 'What have we missed?', widget: 'text' },
];
const SEQUENCE = { kind: 'html', title: 'Who asks whom', html: `<section class="hood" data-part="Who asks whom" data-hood><div data-bit="Who asks whom"><h3>Who asks whom</h3><figure class="graph" aria-label="A refusal"><pre class="mermaid">sequenceDiagram
  actor Ana
  participant Desk as The desk
  participant Shelf as The shelf list
  Ana->>Desk: asks for the atlas
  Desk->>Shelf: reads the list
  Shelf--xDesk: fails
  Desk-->>Ana: refused, and says why</pre></figure></div></section>` };
// Its first Show step is taller than a phone's, and what the Tab key can land on is in the second alone.
const TALL_STEP = { kind: 'html', html: `<section class="story" data-part="The idea"><div data-bit="The idea"><h2>Letters nobody opens</h2><p>${LONG.repeat(16)}</p></div></section>
  <section class="part" data-part="What changes"><div data-bit="What changes"><h2>What changes</h2><details class="fold"><summary>Every letter</summary><p>${LONG}</p></details></div></section>` };
const named = (page, blocks) => blocks.map(({ id: _id, ...b }, i) => (i ? b : { ...b, page }));

async function seed(post, home) {
  await seedTrackFixture(post);
  await seedFront(post);
  const at = {};
  await post('/api/mission/ATLAS', { title: 'A lost book no longer blocks the shelf', state: 'working' });
  const round = async (title, blocks, more = {}) => (await post('/api/board', { title, blocks, ...(more.boardId ? {} : { fresh: true }), ...more })).boardId;
  const done = (id, n, body = {}) => post(`/api/board/${id}/submit`, { action: 'send', round: n, answers: [], comments: [], ...body });
  const of = { mission: 'ATLAS' };
  const main = await round('Lost books: what happens today', ORDINARY, of);
  await done(main, 1);
  await round('Lost books: five questions', ASKS, { ...of, boardId: main });
  await done(main, 2);
  await round('Lost books: ready to build', named('go', goBlocks()), { ...of, boardId: main });
  await done(main, 3);
  await round('Lost books: landing brief', named('landing', landingBlocks()), { ...of, boardId: main });
  const add = async (name, id, n) => { at[name] = `/b/${id}#round:${n}`; };
  await add('ordinary, sent', main, 1);
  await add('questions, sent', main, 2);
  await add('go, sent', main, 3);
  await add('landing', main, 4);
  await add('go', await round('Shelves: ready to build', named('go', [...goBlocks().slice(0, 2), SEQUENCE, ...goBlocks().slice(2)]), of), 1);
  await add('a tall step', await round('Shelves: one long story', named('go', [TALL_STEP]), of), 1);
  await add('ordinary', await round('Shelves: how it stands', ORDINARY, of), 1);
  await add('questions', await round('Shelves: five questions', ASKS, of), 1);
  // Grown once it has loaded, with no change of the window: it scrolls, and is a stop, from then on.
  const late = mock('The whole shelf', 200);
  late.html += `<script>addEventListener('load', function () { setTimeout(function () { document.querySelector('main').style.minHeight = '2600px'; }, 300); });</script>`;
  const alone = await round('A shelf plan', [late]);
  await add('artifact, alone', alone, 1);
  await add('artifact', await round('Shelves: the plan drawn', [mock('The whole shelf', 2600)], of), 1);
  const sample = buildSampleBoard();
  writeBoard(sample, home);
  await add('sample', sample.id, 2);
  if (PAGES) for (const file of readdirSync(PAGES).filter(f => f.endsWith('.json')).sort()) {
    const { title, blocks } = JSON.parse(readFileSync(path.join(PAGES, file), 'utf8'));
    await add(`built: ${file.slice(0, -5)}`, await round(title, blocks), 1);
  }
  return at;
}

// --- the pages ------------------------------------------------------------------------

const standalone = html => `data:text/html;base64,${Buffer.from(html).toString('base64')}`;
const click = (tab, sel, n = 0) => tab.evalPage(`(function () { var el = [].slice.call(document.querySelectorAll(${JSON.stringify(sel)})).filter(function (e) { return e.checkVisibility({ checkVisibilityCSS: true }); })[${n}]; if (!el) throw new Error('nothing to press at ' + ${JSON.stringify(sel)}); el.click(); })()`);
/** The comment on a whole mock, from the button over it, comment mode on or off. */
const openComment = async tab => {
  if (await tab.evalPage(`document.body.classList.contains('comment-mode')`)) await click(tab, '.round-current .comment-btn');
  await click(tab, '.round-current .comment-btn');
};
const has = (tab, sel) => tab.evalPage(`[].some.call(document.querySelectorAll(${JSON.stringify(sel)}), function (e) { return e.checkVisibility({ checkVisibilityCSS: true }) && !e.disabled; })`);
const openAll = tab => tab.evalPage(`[].forEach.call(document.querySelectorAll('.round-current details, main details, .home-page details'), function (d) { if (d.checkVisibility()) d.open = true; })`);

/** Each page as `{ name, url, steps }`: a step is what is done to the page as the one before it
 * left it, its name (null: nothing to read there), whether the keyboard walks it there, at
 * which views it is, and the part of the page it is about where that is not the whole. */
function pagesOf(at, origin) {
  const board = (name, steps) => ({ name, url: origin + at[name], steps });
  const outline = [async (tab, view) => { await click(tab, view.width >= 1000 ? '.outline-shrink' : '.outline-open'); }, 'the outline turned', true];
  const shut = [async (tab, view) => { if (view.width >= 1000) await click(tab, '.outline-shrink'); else await pressKey(tab, 'Escape'); }, null];
  const menu = [async (tab, view) => { if (view.width <= 560) await click(tab, '.corner-more-btn'); }, 'the corner menu', false, view => view.width <= 560, '.corner-menu'];
  const unmenu = [async (tab, view) => { if (view.width <= 560) await click(tab, '.corner-more-btn'); }, null];
  const plain = [async () => {}, 'as it opens', true];
  const inStages = (tab, frames, expr) => Promise.all(frames.filter(f => f.box.kit).map(f => f.run(expr)));
  const folds = [async (tab, view, follow) => { await openAll(tab); await inStages(tab, await follow.frames(), `[].forEach.call(document.querySelectorAll('details'), function (d) { d.open = true; }), 1`); }, 'every fold open', true];
  const shows = [];
  for (let i = 0; i < 10; i++) shows.push([async tab => {
    if (i === 0) { await tab.evalPage(`document.querySelector('#show-open').click()`); await tab.until(`document.body.classList.contains('showing')`, 'Show'); await pressKey(tab, 't'); await click(tab, '.show-names button', 0); } else {
      assert.equal(await tab.evalPage(`document.body.classList.contains('showing')`), true, 'setup: still in Show');
      await pressKey(tab, 'ArrowRight');
    }
    await sleep(250);
  }, `Show ${i + 1}`, i === 0]);
  const unshow = [async tab => { await pressKey(tab, 'Escape'); await tab.until(`!document.body.classList.contains('showing')`, 'Show left'); }, null];
  const comment = [async tab => { await tab.evalPage(`document.querySelector('#comment-mode-toggle').click()`); }, 'comment mode', true];
  const byKey = [async (tab, view, follow) => {
    for (const [what, run] of [['a diagram', e => tab.evalPage(e)], ...(await follow.frames()).slice(0, 1).map(f => ['a stage', f.run])]) {
      const took = await run(`(function () { var el = [].filter.call(document.querySelectorAll('.round-current .mermaid-block svg [tabindex="0"], p[tabindex="0"]'), function (e) { return e.checkVisibility(); })[0]; if (el) el.focus(); return !!el; })()`);
      if (!took) continue;
      await pressKey(tab, 'Enter');
      await tab.until(`!!document.querySelector('.comment-form.open') && document.activeElement.closest('.comment-form')`, `Enter on ${what}, and its comment form`);
      await pressKey(tab, 'Escape');
      await tab.evalPage(`[].forEach.call(document.querySelectorAll('.comment-form.open'), function (f) { f.classList.remove('open'); })`);
    }
  }, null];
  const form = [async tab => {
    if (await has(tab, '.ask-step')) await click(tab, '.ask-step', 1);
    await openComment(tab);
    await tab.evalPage(`(function () { var f = document.querySelector('.comment-form.open'); f.querySelector('input[type=text]').value = 'Keep the atlas, and say so where the reader looks first.'; f.requestSubmit(); })()`);
    await openComment(tab);
  }, 'a comment and its form', true];
  const asks = [];
  for (let i = 1; i <= 5; i++) asks.push([async tab => { await click(tab, '.ask-step', i); }, `question ${i}`, true]);
  const full = [];
  for (const [step, count] of [[1, 4], [2, 5]]) {
    full.push([async tab => { await click(tab, '.ask-step', step); await click(tab, '.is-asked .ask-full'); }, `full size, question ${step}`, step === 1]);
    for (let i = 1; i < count; i++) full.push([async tab => { assert.equal(await tab.evalPage(`document.body.classList.contains('full-size')`), true, 'setup: still at full size'); await pressKey(tab, 'ArrowRight'); }, `full size, question ${step}, picture ${i + 1}`, false]);
    full.push([async tab => { await pressKey(tab, 'Escape'); }, null]);
  }
  const alone = [];
  for (const [what, sel] of [['a diagram', '.mermaid-block .pull-out'], ['a mock', '.html-block .pull-out']]) {
    alone.push([async tab => { await click(tab, `.round-current > ${sel}`); await tab.until(`document.body.classList.contains('full-size')`, 'full size'); }, `full size of ${what} alone`, true]);
    alone.push([async tab => { await pressKey(tab, 'Escape'); await tab.until(`!document.body.classList.contains('full-size')`, 'full size left'); }, null]);
  }
  const answers = [async tab => {
    await click(tab, '.ask-step', 1);
    await click(tab, '.is-asked .btn-defer');
    await click(tab, '.ask-step', 2);
    await click(tab, '.is-asked .card-choice');
    await click(tab, '#send-btn');
  }, 'some answered, Send held back', false];
  const page = (name, url, steps = [plain]) => ({ name, url: origin + url, steps });
  return [
    page('Flow', '/', [plain, [async tab => { await openAll(tab); await tab.evalPage(`[].forEach.call(document.querySelectorAll('button.track-done'), function (b) { if (b.checkVisibility()) b.click(); })`); }, 'every fold and the legend open', true], menu]),
    page('Boards', '/boards', [plain, menu]),
    page('Boards searched', '/boards?q=landing'),
    page('Boards searched in vain', '/boards?q=zeppelin'),
    page('front page', `/track/${FRONT.full}/front`, [plain, outline, shut]),
    page('front page of a grill', `/track/${FRONT.signing}/front`),
    page('front page, parked', `/track/${FRONT.bare}/front`),
    page('front page, by hand', `/track/${FRONT.hand}/front`),
    page('front page, no board', '/track/BINDING/front'),
    board('go', [plain, folds, outline, shut, menu, unmenu, ...shows, unshow, comment, byKey]),
    board('go, sent', [plain]),
    board('a tall step', [plain, shows[0], unshow]),
    board('landing', [plain, folds, ...shows.slice(0, 7), unshow, comment]),
    board('questions', [plain, ...asks, outline, shut, ...full, form, answers]),
    board('questions, sent', [plain, asks[0], asks[1]]),
    board('ordinary', [plain, folds, ...alone, comment, byKey, form]),
    board('ordinary, sent', [plain]),
    board('artifact', [plain, outline, shut, comment]),
    board('artifact, alone', [plain]),
    board('sample', [plain, ...asks.slice(0, 5)]),
    ...Object.keys(at).filter(n => n.startsWith('built: ')).map(n => board(n, [plain, folds, ...shows, unshow])),
    // By the other loopback name, whose cookies are not the signed-in tabs'.
    { name: 'refusal', url: `${origin.replace('127.0.0.1', 'localhost')}/b/none`, steps: [[async tab => { assert.match(await tab.evalPage('document.title'), /claude-board/); }, 'as it opens', true]], stranger: true },
    { name: 'sign-in link, spent', url: `${origin}/signin/none`, steps: [plain], stranger: true },
    { name: 'sign-in, away', url: standalone(renderSignInPage()), steps: [plain] },
    { name: 'sent here from elsewhere', url: standalone(renderListFromElsewherePage(`${origin}/boards`)), steps: [plain] },
  ].filter(p => !ONLY || ONLY.split(',').some(part => p.name.includes(part)));
}

// --- the run --------------------------------------------------------------------------

/** One page at one view, every step of it: `[{ step, fault }]` and what was measured. */
async function readPage(send, onEvent, page, view, cookie) {
  // Show asks for the whole screen, which many windows cannot have at once, and works without.
  const opts = { apart: true, theme: view.theme, prepare: sp => sp('Page.addScriptToEvaluateOnNewDocument', { source: 'Element.prototype.requestFullscreen = undefined;' }) };
  const tab = view.width === 390
    ? await openPhone(send, onEvent, page.url, page.stranger ? 'none' : cookie, opts)
    : await openTab(send, onEvent, page.url, page.stranger ? 'none' : cookie, { ...view, ...opts, expr: '1' });
  const found = [];
  let lines = 0, stops = 0;
  let follow = null, opened = false;
  try {
    tab.frame = () => tab.sp('Runtime.evaluate', { expression: 'new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(r); }); })', awaitPromise: true });
    await tab.sp('Emulation.setFocusEmulationEnabled', { enabled: true });
    await tab.sp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: view.theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    follow = await followFrames(send, onEvent, tab);
    const settle = async () => {
      await tab.quiet();
      // A stage below the window says nothing of itself until it has been in it.
      if (!opened) for (let k = 0; k < 9; k++) { await tab.evalPage(`window.scrollTo({ top: ${k} * innerHeight, behavior: 'instant' })`); await tab.frame(); }
      opened = true;
      // A stage is at its height, and every graph drawn or given up on.
      await tab.until(`[].every.call(document.querySelectorAll('.round-current iframe[data-kit]'), function (f) { return !f.checkVisibility() || f.__cbStageParts; }) && [].every.call(document.querySelectorAll('.round-current pre.mermaid'), function (p) { return !p.checkVisibility() || p.querySelector('svg'); })`, 'the page at rest');
      for (const f of (await follow.frames()).filter(x => x.box.kit)) {
        for (let i = 0; i < 40 && !(await f.run(`[].every.call(document.querySelectorAll('pre.mermaid'), function (p) { return !p.checkVisibility() || p.hasAttribute('data-drawn') || p.hasAttribute('data-raw'); }) && document.fonts.status === 'loaded'`)); i++) await sleep(100);
      }
      // A graph drawn anew at another width takes its size in steps.
      let last = null;
      for (let i = 0; i < 30; i++) {
        const now = JSON.stringify(await Promise.all((await follow.frames()).filter(x => x.box.kit).map(f => f.run(`[document.documentElement.scrollHeight].concat([].map.call(document.querySelectorAll('.kit-drawn svg'), function (s) { return s.getBoundingClientRect().width; }))`))));
        if (now === last) break;
        last = now;
        await sleep(120);
      }
      await tab.frame();
    };
    for (const [act, name, walks, when, within] of page.steps) {
      try {
        if (when && !when(view)) continue;
        await act(tab, view, follow);
        if (!name) continue;
        await settle();
        const keep = SHOTS && (async k => {
          const dir = path.join(SHOTS, page.name.replace(/[^\w]+/g, '-'));
          mkdirSync(dir, { recursive: true });
          const { data } = await tab.sp('Page.captureScreenshot', { format: 'png' });
          writeFileSync(path.join(dir, `${view.width}-${view.theme}-${name.replace(/[^\w]+/g, '-')}-${k}.png`), Buffer.from(data, 'base64'));
        });
        const seen = await auditTab(tab, follow, { keep, within });
        lines += seen.lines;
        seen.faults.forEach(fault => found.push({ step: name, fault }));
        // The stops of a page are its layout's, not its colours': each width walks once.
        if (walks && view.theme === (view.width % 20 ? 'light' : 'dark')) {
          const walked = await walkTab(tab, follow);
          stops += walked.stops;
          walked.faults.forEach(fault => found.push({ step: name, fault }));
        }
      } catch (err) {
        found.push({ step: name || 'between', fault: `stopped: ${err.message}` });
        break;
      }
    }
  } finally {
    follow?.off();
    await tab.close();
  }
  return { found, lines, stops };
}

async function main() {
  requireChrome('browser-check-widths');
  const daemon = await startScratchDaemon('cb-widths');
  try {
    const origin = `http://127.0.0.1:${await daemon.port()}`;
    const at = await seed((route, body) => postJson(`${origin}${route}`, body, daemon.secret), daemon.home);
    const cookie = sessionToken(daemon.secret);
    const pages = pagesOf(at, origin);
    assert.ok(pages.length, `no page named ${ONLY}`);
    await withChrome({ tag: 'cb-widths', manyWindows: true }, async ({ send, onEvent }) => {
      const jobs = pages.flatMap(page => VIEWS.map(view => ({ page, view })));
      const results = new Map(jobs.map(j => [j, null]));
      const queue = [...jobs];
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          results.set(job, await readPage(send, onEvent, job.page, job.view, cookie).catch(err => ({ found: [{ step: 'opening', fault: err.message }], lines: 0, stops: 0 })));
        }
      }));
      for (const page of pages) {
        await row(`${page.name}: at every width, in both themes, nothing sideways, covered or hard to read, and the keyboard reaches it all`, note => {
          const faults = new Map();
          let lines = 0, stops = 0;
          for (const [job, r] of results) {
            if (job.page !== page) continue;
            lines += r.lines;
            stops += r.stops;
            for (const { step, fault } of r.found) {
              const where = faults.get(fault) || new Set();
              where.add(`${job.view.width} ${job.view.theme}, ${step}`);
              faults.set(fault, where);
            }
          }
          note(`${lines} lines of text read, ${stops} stops walked`);
          const told = [...faults].map(([fault, where]) => `${fault}  [${[...where].slice(0, 3).join('; ')}${where.size > 3 ? `; ${where.size - 3} more` : ''}]`);
          assert.ok(!told.length, `${told.length} faults\n    ${told.join('\n    ')}`);
          assert.ok(lines > 0, 'setup: something was measured');
        });
      }
      await row('an open comment box is let off what it covers and nothing else, and the wash over its part while it is thin: a box past the window or under something and a wash that hides the words are faults', async () => {
        const tab = await openTab(send, onEvent, origin + at.ordinary, cookie, { width: 1288, height: 900, theme: 'light', apart: true, expr: '1' });
        const follow = await followFrames(send, onEvent, tab);
        try {
          tab.frame = () => tab.sp('Runtime.evaluate', { expression: 'new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(r); }); })', awaitPromise: true });
          await tab.until(`document.querySelector('.round-current pre.mermaid svg')`, 'the diagram drawn');
          await openComment(tab);
          await tab.quiet();
          const told = async change => {
            await tab.evalPage(`(function () { var f = document.querySelector('.comment-form.open'); ${change} })()`);
            return (await auditTab(tab, follow, { most: 1 })).faults.filter(f => /comment-form|comment-part/.test(f));
          };
          assert.deepEqual(await told(''), [], 'as it opens');
          assert.match((await told(`document.querySelector('.comment-part').style.background = 'rgb(255, 255, 255)';`)).join(), /covered: text .* under div\.comment-part/, 'the wash gone thick');
          await tab.evalPage(`document.querySelector('.comment-part').style.background = ''`);
          assert.match((await told(`f.style.transform = 'translateX(-1200px)';`)).join(), /^past the window: form\.comment-form/, 'pushed out of the window');
          assert.match((await told(`f.style.transform = ''; var over = document.createElement('div'), r = f.getBoundingClientRect(); over.id = 'over'; over.setAttribute('popover', 'manual'); over.style.cssText = 'position:fixed;inset:auto;margin:0;width:60px;height:60px;left:' + r.left + 'px;top:' + r.top + 'px'; document.body.appendChild(over); over.showPopover();`)).join(), /^covered: form\.comment-form\S* under div#over/, 'under something');
        } finally {
          follow.off();
          await tab.close();
        }
      });
    });
  } finally {
    await daemon.stop();
  }
}

await runMain(null, main, { failText: n => `${n} page(s) FAILED` });
console.log('\nall pages ok');
