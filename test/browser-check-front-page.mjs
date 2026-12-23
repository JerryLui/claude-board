// Real-browser check for a mission's front page at 390, 820, 1288 and 1600 in both themes:
// nothing scrolls sideways or is cut, every link and button can be pressed, no text is
// under 11.5px, the go page's graph is drawn with its source gone, down the page where it would
// not fit across, no node or label past its edges unless its text is at its smallest and it
// scrolls in its own box. Then the live page: a step
// moved redraws the steps and leaves the graph and a half-written comment alone, a wait on
// another mission lands on that step, and opening a mission lands on the round that waits. And a
// landing whose merge waits is opened at its top from every view that links it, from a tab already
// on its board too, while Back finds the place it was left at.
//
// NOT wired into test/run.mjs's `checks` array, on purpose: that suite has to pass on a
// machine with no Chrome installed. Run this one by hand:
//
//   node test/browser-check-front-page.mjs
//
// Without Chrome it prints a skip line and exits 0.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { sessionToken } from '../src/secret.mjs';
import { runMain, skipFile } from './support.mjs';
import { CHROME, getJson, guardRun, openTab, postJson, row, startScratchDaemon, unfitBoxes, withChrome } from './browser-support.mjs';
import { labelBlock, landingBlocks } from './fixtures/kit-pages.mjs';
import { FRONT, seedFront } from './front-fixture.mjs';

if (!existsSync(CHROME)) skipFile('browser-check-front-page', `browser-check-front-page: no Chrome at ${CHROME} (set CLAUDE_BOARD_CHROME_BIN to override)`);
guardRun('browser-check-front-page', { deadlineMs: 240000 });

const SETTLED = `!document.querySelector('.front-graph') || document.querySelector('.front-graph[data-drawn]') ? 1 : null`;
const LOOK = `(function () {
  var shown = function (el) { return el.getClientRects().length > 0; };
  var page = document.querySelector('#front-page'), edge = page.getBoundingClientRect();
  var name = function (el) { return el.tagName.toLowerCase() + ' "' + el.textContent.trim().slice(0, 40) + '"'; };
  var texts = [].slice.call(page.querySelectorAll('h2, h3, p, b, small, dt, dd, li, a, button, label, span')).filter(shown).filter(function (el) { return !el.closest('.front-said, .front-graph') && el.textContent.trim(); });
  var graph = page.querySelector('.front-graph'), svg = graph && graph.querySelector('svg');
  var box = graph && graph.getBoundingClientRect();
  return {
    page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
    outside: texts.filter(function (el) { var r = el.getBoundingClientRect(); return r.left < edge.left - 0.5 || r.right > edge.right + 0.5; }).map(name),
    small: texts.filter(function (el) { return parseFloat(getComputedStyle(el).fontSize) < 11.4; }).map(name),
    low: [].slice.call(page.querySelectorAll('.front-btn, .front-open, .front-card')).filter(shown).filter(function (el) { return el.getBoundingClientRect().height < 43.95; }).map(name),
    graph: svg ? { source: shown(graph.querySelector('pre')), across: svg.viewBox.baseVal.width > svg.viewBox.baseVal.height, scale: svg.getBoundingClientRect().width / svg.viewBox.baseVal.width,
      scrolls: graph.scrollWidth > graph.clientWidth + 1, fades: getComputedStyle(graph).maskImage !== 'none', nodes: svg.querySelectorAll('.node').length,
      cut: [].slice.call(svg.querySelectorAll('.node, .edgeLabel')).filter(function (n) { var r = n.getBoundingClientRect(); return r.width && (r.left < box.left - 1 || r.right > box.right + 1); }).length } : null,
  };
})()`;

async function main() {
  const daemon = await startScratchDaemon('cb-front');
  try {
    const origin = `http://127.0.0.1:${await daemon.port()}`;
    const post = (route, body) => postJson(`${origin}${route}`, body, daemon.secret);
    const boardId = await seedFront(post);
    const cookie = sessionToken(daemon.secret);
    await withChrome({ tag: 'cb-front' }, async ({ send, onEvent }) => {
      const open = async (path, width, theme) => {
        const tab = await openTab(send, onEvent, `${origin}${path}`, cookie, { width, height: 900, theme, expr: '1' });
        return tab;
      };
      for (const width of [390, 820, 1288, 1600]) for (const theme of ['light', 'dark']) {
        for (const [what, key] of Object.entries(FRONT)) {
          await row(`${what}, ${width} ${theme}: nothing sideways, cut, too small to read or to press${what === 'full' ? '; its graph drawn and readable' : ''}`, async note => {
            const tab = await open(`/track/${key}/front`, width, theme);
            try {
              await tab.until(SETTLED, 'the graph');
              const seen = await tab.evalPage(LOOK);
              assert.ok(seen.page[0] <= seen.page[1], `${seen.page[0]}px in ${seen.page[1]}px`);
              assert.deepEqual([seen.outside, seen.small, seen.low], [[], [], []]);
              assert.equal(!!seen.graph, what === 'full');
              if (!seen.graph) return;
              note(`graph at ${seen.graph.scale.toFixed(2)}, ${seen.graph.across ? 'across' : 'down'}`);
              const held = seen.graph.scrolls && seen.graph.scale < 0.751;
              assert.deepEqual([seen.graph.source, seen.graph.nodes], [false, 7]);
              assert.ok(!seen.graph.scrolls || held, 'a graph scrolls only once its text is at its smallest');
              assert.equal(seen.graph.fades, seen.graph.scrolls, 'an edge fades only where more lies beyond it');
              assert.ok(held || seen.graph.cut === 0, `${seen.graph.cut} nodes or labels past its edges`);
              assert.ok(seen.graph.scale >= 0.749 && seen.graph.across === (width >= 1288), JSON.stringify(seen.graph));
            } finally {
              await tab.close();
            }
          });
        }
      }

      await row('every box of the go page\'s graph is as large as its words are drawn', async () => {
        await post('/api/mission/LABELLED', { title: 'A loan is refused in words', phase: 'direct', state: 'working' });
        await post('/api/board', { title: 'Loans: ready to build', mission: 'LABELLED', blocks: [{ ...labelBlock(), page: 'go' }] });
        const tab = await open('/track/LABELLED/front', 1288, 'light');
        try {
          await tab.until(`document.querySelector('.front-graph[data-drawn]')`, 'the graph');
          assert.deepEqual(await tab.evalPage(unfitBoxes('.front-graph')), { nodes: 8, unfit: [] });
        } finally {
          await tab.close();
        }
      });

      await row('live: a moved step redraws the steps, and the drawn graph and a half-written comment stay as they are', async () => {
        const tab = await open(`/track/${FRONT.full}/front`, 1288, 'light');
        try {
          await tab.until(SETTLED, 'the graph');
          await tab.evalPage(`document.querySelector('.front-graph svg').id = 'kept'; document.querySelector('.front-comment textarea').value = 'half a'; 1`);
          await post(`/api/mission/${FRONT.full}/step/prepare`, { state: 'done' });
          const counts = await tab.until(`(function () { var c = document.querySelector('.front-hd small').textContent; return c === '3 of 8 done' ? c : null; })()`, 'the repaint');
          assert.equal(counts, '3 of 8 done');
          assert.deepEqual(await tab.evalPage(`[!!document.querySelector('.front-graph svg#kept'), document.querySelector('.front-comment textarea').value]`), [true, 'half a']);
        } finally {
          await tab.close();
        }
      });

      for (const [says, from, act, to] of [
        ['a wait on another mission\'s step lands on that step', `/track/${FRONT.full}/front`, `document.querySelector('#step-bind .front-step-wait a').click()`, '/track/BINDING/front#step-glue'],
        ['opening a mission lands on the round that waits on the PM', '/', `location.href = '/track/${FRONT.full}'`, `/b/${boardId}#round:4`],
      ]) {
        await row(says, async note => {
          const tab = await open(from, 1288, 'light');
          try {
            await tab.evalPage(`${act}; 1`);
            let at = '';
            for (let i = 0; i < 100 && at !== to; i++) {
              await new Promise(resolve => setTimeout(resolve, 50));
              at = await tab.evalPage('location.pathname + location.hash').catch(() => at);
            }
            note(at);
            assert.equal(at, to);
          } finally {
            await tab.close();
          }
        });
      }

      const session = pid => ({ session: { pid, procStart: '2026-01-01T10:00:00Z' } });
      const landing = () => landingBlocks().map(({ id, ...b }) => (b.kind === 'question' ? { ...b, action: 'merge' } : b.kind === 'html' ? { ...b, page: 'landing' } : b));
      const lands = async (key, title) => {
        await post(`/api/mission/${key}`, { title, phase: 'landing', state: 'needs-you' });
        return (await post('/api/board', { title: `${title}: landing brief`, mission: key, ...session(81101), blocks: landing() })).boardId;
      };
      const onTop = await lands('ONTOP', 'A lost atlas');
      const passed = await lands('PASSED', 'A lost globe');
      await post('/api/board', { boardId: passed, title: 'A note since', mission: 'PASSED', ...session(81102), blocks: [{ kind: 'markdown', text: 'Nothing to answer.' }] });
      const PLACE = `(function () {
        var round = document.querySelector('.round-current');
        return { at: location.pathname + location.hash, round: round && round.getAttribute('data-round'), y: Math.round(scrollY), room: document.documentElement.scrollHeight - innerHeight, asked: !!document.activeElement.closest('.question-block') };
      })()`;
      const place = async (tab, at) => {
        let seen = null;
        for (let i = 0, same = 0; i < 100 && same < 6; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          const now = await tab.evalPage(PLACE).catch(() => null);
          same = now && now.round && now.at === at && now.room > 400 && JSON.stringify(now) === JSON.stringify(seen) ? same + 1 : 0;
          seen = now;
        }
        return seen;
      };
      const leaveAndBack = async (tab, id) => {
        await tab.evalPage(`scrollTo({ top: 300, behavior: 'instant' }); 1`);
        await tab.evalPage(`location.hash = '#elsewhere'; 1`);
        await tab.evalPage(`scrollTo({ top: 0, behavior: 'instant' }); history.back(); 1`);
        assert.equal((await place(tab, `/b/${id}#round:1`)).y, 300);
      };
      const assertTop = (seen, at) => assert.deepEqual([seen.at, seen.round, seen.y, seen.asked], [at, '1', 0, false], JSON.stringify(seen));

      for (const [key, id] of [['ONTOP', onTop], ['PASSED', passed]]) for (const [what, from, link] of [
        ['card', '/', `.flow-ask[data-key="${key}"] .flow-ask-title`],
        ['card\'s Answer button', '/', `.flow-ask[data-key="${key}"] a.flow-open`],
        ['front page\'s open question', `/track/${key}/front`, '.front-card[data-card="question"]'],
      ]) {
        await row(`a ${what} opens a landing whose merge waits at its top${id === passed ? ', past a later round of its board' : ''}`, async () => {
          const tab = await open(from, 1288, 'light');
          try {
            await tab.until(`document.querySelector(${JSON.stringify(link)})`, 'the link');
            await tab.evalPage(`document.querySelector(${JSON.stringify(link)}).click(); 1`);
            assertTop(await place(tab, `/b/${id}#round:1`), `/b/${id}#round:1`);
          } finally {
            await tab.close();
          }
        });
      }

      for (const [what, id, hash] of [['on that round', onTop, ''], ['at its merge question', onTop, 'question'], ['on a later round', passed, '']]) {
        await row(`a tab already on the board ${what}, scrolled down, goes to the landing's top at its address, and Back finds the place left`, async () => {
          const { actions: [{ question }] } = await getJson(`${origin}/api/mission/${id === onTop ? 'ONTOP' : 'PASSED'}`, daemon.secret);
          const tab = await open(`/b/${id}${hash && `#question:1:${question}`}`, 1288, 'light');
          try {
            if (hash) assert.equal((await place(tab, `/b/${id}#question:1:${question}`)).asked, true, 'setup: its own address opens the question');
            await tab.evalPage(`scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }); 1`);
            await tab.evalPage(`location.hash = '#round:1'; 1`);
            const top = await place(tab, `/b/${id}#round:1`);
            assert.deepEqual([top.round, top.y], ['1', 0]);
            await leaveAndBack(tab, id);
          } finally {
            await tab.close();
          }
        });
      }
      await row('a reader who scrolls a landing before it has loaded is left there, and Back to the entry the tab opened on finds the place left', async () => {
        const tab = await openTab(send, onEvent, `${origin}/b/${onTop}#round:1`, cookie, { width: 1288, height: 900, theme: 'light', expr: '1',
          prepare: sp => sp('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', function () { scrollTo({ top: 200, behavior: 'instant' }); });` }) });
        try {
          assert.equal((await place(tab, `/b/${onTop}#round:1`)).y, 200);
          await leaveAndBack(tab, onTop);
        } finally {
          await tab.close();
        }
      });
    });
  } finally {
    await daemon.stop();
  }
}

runMain('browser-check-front-page', main);
