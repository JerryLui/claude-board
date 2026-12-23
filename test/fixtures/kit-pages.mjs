// A go page and a landing in the page kit's own classes, the shapes PROTOCOL.md's "The
// page kit" documents, about a made-up lending library.

const TOP = `<header class="hero" data-part="Top" data-bit="The idea">
  <div><p class="kind">Go page</p><h1>A lost book no longer blocks the shelf</h1>
  <p class="lead">The shelf list is what the library lends from. Today one lost book can hold a whole shelf for days.</p></div>
  <div class="turn">
    <div class="today"><small>Today</small><b>Ana's shelf is locked</b><p>Two things Bo reported are in the way:</p><ul class="chips"><li>a lost atlas</li><li>a torn map</li></ul></div>
    <div class="after"><small>After this</small><b>Ana's shelf opens</b><p>One is set aside, one stays:</p><ul class="chips"><li>a lost atlas</li><li class="off">a torn map</li></ul></div>
  </div>
</header>`;

const STORY = `<section class="story" data-part="What happens today">
  <div data-bit="What happens today"><h2>What happens today</h2><p id="day">On Monday Bo reports a lost atlas. An hour later Ana wants to lend from the same shelf, and she is refused until Bo is done.</p></div>
  <div data-bit="What we decided"><h2>What we decided</h2><ol class="decided"><li>A lost book is set aside at once.</li><li>A torn one stays on its shelf. <em class="tag" data-own>Against the recommendation</em></li></ol></div>
</section>
<section class="part" data-part="What you will see">
  <div data-bit="What you will see"><h2>What you will see working</h2><ol class="cards">
    <li><h3>Ana lends from the shelf</h3><p class="result good">It works, and the atlas is listed as set aside.</p></li>
    <li><h3>Bo finds the atlas again</h3><p class="result good">It is back on the shelf within the hour.</p></li>
    <li><h3>An old copy of the list is used</h3><p class="result warn">It is refused, and says why.</p></li></ol></div>
  <div data-bit="What it does not do"><h2>What it does not do</h2><ul class="picks"><li>A torn book waits for someone to mend it. <em class="tag">Accepted risk</em></li><li><span class="spoken">Settled B2, ask 14: </span>A new shelf is still added by hand.</li></ul></div>
</section>`;

export const FLOW = `flowchart LR
  ask[Ana asks for a shelf] --> read[Read what is on it]
  read --> compare{Is a book lost?}
  compare -->|no| lend[Lend as today]
  compare -->|yes| aside[Set the book aside]:::new
  aside --> note[Write it on the list]:::changed
  note --> lend --> tell[Tell Bo what was set aside] --> close[Close the day's report]
  compare -->|can't tell| stop[Refuse, and say why]:::stop
  stop --> hold[Lock the whole shelf]:::removed`;

const LONG_FLOW = `flowchart LR
${Array.from({ length: 13 }, (_, i) => `  s${i}[Step number ${i + 1} of the long night run] -->|and then| s${i + 1}[Step number ${i + 2} of the long night run]`).join('\n')}`;

/** Labels whose lines break elsewhere in another weight than the one they are drawn in. */
const LABELS = `flowchart LR
  read[Read what is on the shelf]:::new --> list[List what this loan changes]:::changed --> lose{Would it lose anything?}
  read --> done[List the finished version]:::new --> lose
  lose -->|its own shelf| branch[Refused: update your branch] --> desk
  lose -->|no, or a leftover| lend[Lend] --> desk[The desk says what went and stayed]:::changed
  lose -->|anything else| reset[Refused: reset the shelf first] --> desk`;
export const labelBlock = () => ({ kind: 'html', html: `<section class="hood" data-part="Under the hood" data-hood><div data-bit="How it works"><h2>Under the hood</h2><figure class="graph" aria-label="How a loan is refused"><pre class="mermaid">${LABELS.replace(/>/g, '&gt;')}</pre></figure></div></section>` });

const hood = (graphs, rest) => `<section class="hood" data-part="Under the hood" data-hood>
  <div data-bit="How it works"><div class="head"><div><h2>Under the hood</h2><p class="sub">A small check reads the shelf before anyone lends from it. A lost book is one the finder reported and nobody has seen since.</p></div>
    <ul class="key"><li class="new">New</li><li class="changed">Changed</li><li class="removed">Removed</li><li>As today</li></ul></div>
  ${graphs}
  <ol class="points"><li><b>The check</b> runs before every loan.</li><li><b>A lost book</b> is set aside, never deleted.</li><li><b>A doubt</b> refuses the loan.</li></ol></div>
  <div data-bit="What we change"><h3>What we change</h3><div class="repos">
    <div><h4>shelf-service</h4><p>Keeps the shelves</p><ul class="changes"><li class="new"><b>A set-aside list</b> (<code>aside.json</code>)</li><li class="changed"><b>The loan rule</b>, which refused every lost book</li></ul></div>
    <div><h4>front-desk</h4><p>What Ana sees</p><ul class="changes"><li class="changed"><b>The refusal</b> names the reason</li><li class="removed"><b>The shelf lock</b></li></ul></div></div></div>
  ${rest}
</section>`;

export const COMMAND = `shelf check --all \\
  --quiet    # two  spaces`;

const GO_REST = `<div data-bit="What we turned down"><h3>What we chose, and turned down</h3><ul class="picks"><li><h3>Set aside, not delete</h3><p><em>Turned down:</em> deleting it. A found book could not come back.</p></li></ul></div>
  <div data-bit="How we'll know"><h3>How we'll know, and the way back</h3><ul class="picks"><li>We run the check on a copy of every shelf.</li><li>If it goes wrong, we undo the merge.</li></ul></div>`;

const STEPS = `<section class="part" data-part="The steps to done" data-own><div data-bit="The steps to done"><h2>The steps to done</h2><ol class="steps">
  <li class="you"><small>You</small><b>Merge the service</b><p>Changes nothing yet</p></li><li class="you"><small>You</small><b>Merge the front desk</b></li>
  <li><small>Agent</small><b>Watch the first book set aside</b><p>The day after</p></li></ol></div>
  <div class="folds"><details class="fold"><summary>The checklist <small>3 lines</small></summary><div class="text"><ul><li>One line</li><li>Another line</li></ul><pre><code>${COMMAND}</code></pre></div></details></div></section>`;

const html = (id, title, text) => ({ id, kind: 'html', title, html: text });
const question = (id, action, prompt, options) => ({
  id, kind: 'question', widget: 'single', prompt, ...(action ? { action } : {}), options: options.map(label => ({ id: label.toLowerCase().replace(/\W+/g, '-'), label })),
});

export const goBlocks = () => [
  html('go-story', 'The story', TOP + STORY),
  html('go-hood', 'Under the hood', hood(`<figure class="graph" aria-label="How a loan works. The check reads the shelf first."><pre class="mermaid">${FLOW}</pre></figure>
  <figure class="graph" aria-label="The night run"><pre class="mermaid">${LONG_FLOW}</pre></figure>
  <figure class="graph" aria-label="What is stored"><pre class="mermaid">erDiagram
  SHELF ||--o{ BOOK : holds
  BOOK { string title
    date lost_on }</pre></figure>`, GO_REST)),
  html('go-steps', 'The steps to done', STEPS),
  { id: 'go-fold', kind: 'markdown', title: 'Settled', text: Array.from({ length: 20 }, (_, i) => `- Settled line ${i + 1}`).join('\n'), details: 'One choice made for you.' },
  question('go-ask', null, 'Start the build?', ['Fire', 'Hold']),
];

const drawing = (width, height) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/></svg>`).toString('base64')}`;
const shot = (caption, width, height, marks = '', more = '') => ({ kind: 'html', html: `<!doctype html><html lang="en"><head><title>The shelf</title></head><body><figure class="shot">${caption}<div class="frame"><img src="${drawing(width, height)}" alt="The shelf" width="${width}" height="${height}">${marks}</div>${more}</figure></body></html>` });

/** A landing's strip of pictures drawn with the kit, the last screen a page with a look of its own. */
export const pictureStrip = () => ({ id: 'land-pictures', kind: 'strip', title: 'Pictures', shots: [
  { title: 'The shelf', after: shot('<figcaption><span class="tag k">Changed</span><b>After</b><span>The shelf, open</span></figcaption>', 1600, 800,
    '<span class="box" style="left:10%;top:20%;width:50%;height:25%"></span><span class="pointer right" style="left:70%;top:50%;width:3%"></span>', '<p class="note">Taken on a copy of the shelf.</p>'), before: shot('', 1600, 800) },
  { title: 'The desk', after: { kind: 'html', html: '<style>body{background:#ffffff;color:#111111}figure{margin:0}</style><figure class="lone"><p>The desk</p></figure>' } },
] });

export const landingBlocks = () => [
  html('land-top', 'The result', `<header class="hero" data-part="Top" data-bit="The result"><div><p class="kind">Landing <small>second brief</small></p><h1>A lost book no longer blocks the shelf</h1><p class="lead">It is built the way you agreed, with one change.</p></div>
  <ul class="verdicts"><li class="mine" data-own><b>1 thing only you can clear</b><p>The release, right below</p></li><li class="good"><b>All 3 examples shown</b><p>On a copy of every shelf</p></li><li class="warn"><b>1 thing changed</b><p>Since you said go</p></li><li class="bad"><b>1 check is red, not because of this</b><p>Another change fails the same way.</p></li></ul></header>
<section class="part" data-part="Only you can clear" data-own><div class="own" data-bit="Only you can clear"><h2>What only you can clear</h2><ul><li><b>The release to every branch library</b><p>Your Merge does not start it.</p><em>Its own yes</em></li></ul></div></section>
<section class="part" data-part="What changed"><div data-bit="What changed"><h2>What changed since you said go</h2><p class="sum">One small thing: a rare book we can't place.</p><div class="diffs">
  <details><summary>A book with no label stays on its shelf, so someone has to look at it.</summary><div class="sides"><p><small>You agreed</small>Every lost book is set aside.</p><p><small>What you got</small>One without a label stays.</p></div></details></div></div></section>
<section class="part" data-part="Shown working"><div data-bit="Shown working"><h2>What you will see working</h2><ol class="cards"><li><h3>Ana lends from the shelf</h3><p class="result good">It works.</p><p class="proof"><b>set aside</b> a lost atlas<br><i>not seen</i> Bo's name</p></li><li><h3>An old list is used</h3><p class="result bad">It was accepted.</p></li></ol></div></section>`),
  html('land-hood', 'Under the hood', hood(`<figure class="graph" aria-label="How a loan works"><pre class="mermaid">${FLOW}</pre></figure>
  <figure class="graph" aria-label="A refusal"><pre class="mermaid">graph TD
  desk[The desk] --> why[The reason]:::changed --> ana[Ana]</pre></figure>`, `<div data-bit="The pull requests"><h3>The pull requests</h3><div class="prs"><article class="pr"><div><p class="from"><a href="https://example.com/pull/12">shelf-service #12</a> Keeps the shelves</p><h4>A lost book is set aside, not deleted</h4><p class="size"><progress max="100" value="29"></progress> 364 new lines in 13 files, 71% of them tests</p>
  <ul class="changes"><li class="new"><b>A set-aside list</b><br><em class="tag warn">Built differently</em></li></ul></div><pre class="code">shelf check
  read the shelf     look at every book on it, and say which were lost since the last count
  read the list      a book with no label stays, and is named to whoever looks after the shelf
<ins>+ set aside</ins>          <small># new</small>
<del>- refuse</del></pre></article></div></div>`)),
  html('land-todo', 'Your steps', `<section class="part" data-part="Your steps" data-own><div data-bit="Your steps"><h2>Your steps after the merge</h2><ol class="todo"><li><div><h3>Run the check once</h3><p>As the library's owner.</p></div><pre>${COMMAND}</pre></li><li><div><h3>Approve it</h3><p>The page shows one new right.</p></div><a class="btn" href="https://example.com/approve">Open the approval</a></li></ol></div></section>`),
  { id: 'land-screens', kind: 'strip', title: 'The screens', shots: [
    { title: 'The shelf', after: { kind: 'html', html: '<div style="height:900px;background:#445566;color:#ffffff">The shelf, open</div>' }, before: { kind: 'html', html: '<p>The shelf, locked</p>' } },
    { title: 'The desk', after: { kind: 'html', html: '<p>The desk</p>' } }] },
  question('land-ask', null, 'Merge the pull request?', ['Merge', 'Needs changes', 'Hold']),
];

/** A landing that opens on what needs an answer: the rest stands under its merge question as
 * closed rows, one of them its strip, and the parts of Under the hood behind tabs. */
export const rowsLanding = () => [
  html('open-top', 'The result', `<header class="hero" data-part="Top" data-bit="The result"><div><p class="kind">Landing</p><h1>A lost book no longer blocks the shelf</h1><p class="lead">It is built the way you agreed, with two changes.</p></div></header>
<section class="part" data-part="Only you can clear" data-own><div class="own" data-bit="Only you can clear"><h2>What only you can clear</h2><ul><li><b>The release to every branch library</b><p>Your Merge does not start it.</p><em>Its own yes</em></li></ul></div></section>
<section class="part" data-part="What changed"><div data-bit="What changed"><h2>What changed since you said go</h2><div class="diffs">
  <details><summary>A book with no label stays on its shelf, so someone has to look at it.</summary><div class="sides"><p><small>You agreed</small>Every lost book is set aside.</p><p><small>What you got</small>One without a label stays.</p></div></details></div></div></section>`),
  question('open-ask', 'merge', 'Merge with this difference?', ['Merge', 'Needs changes', 'Hold']),
  html('open-shown', 'What you will see', `<div class="rows">
<details class="row" data-part="What you will see"><summary>What you will see working <small>3 of 3 shown</small></summary>
  <div data-bit="What you will see"><ol class="cards"><li><h3>Ana lends from the shelf</h3><p class="result good">It works.</p></li><li><h3>Bo finds the atlas again</h3><p class="result good">It is back within the hour.</p></li><li><h3>An old list is used</h3><p class="result good">It is refused, and says why.</p></li></ol></div></details>
<details class="row" data-part="What nobody has seen"><summary>What nobody has seen yet <small>1 thing</small></summary>
  <div data-bit="What nobody has seen"><ul class="picks"><li>The first real count of a branch library.</li></ul></div></details>
</div>`),
  { ...pictureStrip(), id: 'open-pictures' },
  html('open-hood', 'Under the hood', `<div class="rows">
<details class="row hood" data-part="Under the hood" data-hood><summary>Under the hood <small>1 rule, 1 pull request</small></summary>
  <div class="tabs">
    <section data-tab="How it flows"><div data-bit="How it works"><p class="sub">A small check reads the shelf before anyone lends from it.</p>
      <figure class="graph" aria-label="How a loan works. The check reads the shelf first."><pre class="mermaid">${FLOW}</pre></figure></div></section>
    <section data-tab="What changes"><div data-bit="What we change"><div class="repos"><div><h4>shelf-service</h4><p>Keeps the shelves</p><ul class="changes"><li class="new"><b>A set-aside list</b></li><li class="changed"><b>The loan rule</b></li></ul></div></div></div>
      <div data-bit="The pull request"><h3>The pull request</h3><figure class="graph" aria-label="A refusal"><pre class="mermaid">graph TD
  desk[The desk] --> why[The reason]:::changed --> ana[Ana]</pre></figure><pre>${COMMAND}</pre></div></section>
    <section data-tab="The way back"><div data-bit="The way back"><p id="undo">We undo the merge.</p></div></section>
  </div></details>
<details class="row" data-part="Your steps" data-own><summary>Your steps after the merge <small>2 steps</small></summary>
  <div data-bit="Your steps"><ol class="todo"><li><div><h3>Run the check once</h3></div><pre>${COMMAND}</pre></li><li><div><h3>Approve it</h3></div></li></ol></div></details>
<details class="row" data-part="The checklist"><summary>The checklist <small>3 lines</small></summary>
  <div class="text"><ul><li>Every shelf is counted</li><li>The night run is quiet</li><li>The desk was told</li></ul></div></details>
</div>`),
];
