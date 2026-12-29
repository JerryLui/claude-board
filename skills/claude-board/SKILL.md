---
name: claude-board
description: One browser page for a round of questions or an artifact to react to. Read before showing the user a mock or diagram, before questions your session's own rules send to the board, or when a skill names the board.
---

<!-- Copied by install.sh from the clone's skills/claude-board/SKILL.md; edit it there, since a reinstall overwrites this copy. -->

# claude-board

A board is a browser page carrying a round of questions, shown one at a time with their pictures and context beside them. The reviewer answers in any order, comments on a rendered stage or diagram by clicking it, and submits once.

## The call

`ask`, on the `claude-board` MCP server (`mcp__claude-board__ask` in Claude Code; Codex and OpenCode prefix it their own way):

```js
ask({ title, blocks, wait, fresh, mission })
```

- `title`: `<work>: <this round>`, the work named the same way every round. Round 1's title names the board for good; the page adds `Round N` itself, and the outline lists the round by what follows the colon.
- `blocks`: the ordered array the page shows. Each call posts one round to this conversation's board, which surfaces itself.
- **A round carries at most 6 questions or about 4,000 characters of prompts, explainers and options**, whichever comes first. Post a branch's questions together and split a branch too big for one round across rounds; only a question whose shape depends on an answer in this round waits for the next.
- `fresh` (default `false`) declares **you have posted no board in this conversation**. Pass it on your first `ask` whenever no board URL of yours is visible further up, and always after a `/clear`; never on later rounds, or each round gets its own board. It closes any open round on the board it leaves and names that board (`Abandoned board: <url>`) for `read`.
- `mission`: a stored mission's key, linking this round's board to that mission so it shows on the mission's pages and the PM's waiting list. Pass it when you post a mission's work from a process that is not the mission's bound session, as a stand-in poster does; a session bound to a mission needs none, and naming its own changes nothing. A key that is malformed, names no stored mission, or names a mission other than your session's is refused, naming the key, and nothing is posted.
- `wait` (default `false`): a question round blocks until the reviewer submits, chooses Discuss, or the clock runs out: 50 minutes by default, restarted by each pick, note or comment the reviewer makes on the round. A content-only round returns once it lands. `wait: true` makes a page board round (below) block too and return its comments, possibly none, in this call's packet. It does nothing elsewhere.

**Say the board's URL in chat after every round.** A `/compact` rebuilds your context from the conversation, not from tool results, and a board you forget you have is abandoned by your next `ask`.

## Content blocks, by reference

```js
// lines is [from, to], 1-based inclusive; section is a heading slug; omit both for the whole file
{ kind: 'code',     source: { path: 'src/server.mjs', lines: [40, 72] } }
{ kind: 'markdown', source: { path: 'docs/notes.md', section: 'acceptance-criteria' } }
{ kind: 'mermaid',  source: { path: 'docs/flow.mmd' } }
{ kind: 'html',     source: { path: 'render.html' } }   // whole file only: lines/section are refused
{ kind: 'compare',  left: { label, block }, right: { label, block } }   // two content blocks, side by side
{ kind: 'strip', title, shots: [{ title, summary?, thumb?, after: { kind: 'html', source }, before? }] }   // a screen viewer, top level only
```

- The reference lives under `source` (a top-level path resolves to nothing) and is snapshotted at post time.
- **`section` is the heading's slug, not its text**: `## Open questions` is `section: 'open-questions'`.
- By value: `markdown` and `mermaid` may carry `text`, `html` may carry `html`, when no file backs it. `code` always needs a `source`. Otherwise reference the file.
- Anything judged by looking (a mock, a layout, a chart, a diagram, competing designs) goes up as `html` or `mermaid`; `markdown` and `code` carry what is read as text.
- A commentable block carries the comment control and the click-to-anchor gesture. Only the rendered kinds are — `mermaid` and `html` — and they are wherever they appear, including inside a question's `context` and inside a `compare` side. `markdown` and `code` are not, anywhere. The rule is drawn on kind, never on position, except a page board, which is commentable only when posted with `wait: true`.
- **The reviewer turns on Comment, in the bar above the mock or diagram (in the header on a named round and a page board), and clicks one part**, or an empty spot of a mock for the whole of it. In a mock the comment is named by the part's own words and the last `h1` to `h3` before it, so **open each section of a mock with a real heading**: a part with none before it, or under a heading your script draws, is named by its words alone. A part with no words is named by its `aria-label`, `alt` or `title`, so give an icon button one. A part your script draws can be commented on, and is found until you change the mock: then the comment is lost, so write what the reviewer should comment on in the markup where you can.
- A reference resolves inside the board's project directory (relative or absolute) or a reference root: `~/.claude/skills`, `~/.claude/commands`, `~/.claude/agents` and `~/Documents/renders` by default. Any other directory needs adding to `CLAUDE_BOARD_REF_ROOTS` and a rerun of `install.sh`; until then its content goes up by value.
- **A post carrying a reference that fails to resolve is refused whole** with a 400 naming the project directory, the roots in force and the ways out; nothing is stored or shown.
- **Any block may carry card fields**, each left out when unused: `title` (the card's title line), `status: { label, tone }` (a verdict chip at the card's right edge, tone `'good'`, `'warn'`, `'bad'` or `'neutral'`), `summary` (a short summary under the title, markdown) and `details` (markdown folded closed, its fold named by `detailsLabel`, "Details" by default). Title each card, put a verdict in `status` and fold the supporting material into `details`. A question takes only `details` and `detailsLabel`: its prompt, answer state and explainer fill the rest.
- **`page` names the round**: `'go'` on a go page (the plan signed off before a build), `'landing'` on a landing (the finished work before its merge), on the post's first block. One name per post; two different ones refuse it. Leave it out on every other round.
- **A named round is drawn by the board's page kit**, as one page with no card, frame or fold: send its `html` blocks as plain HTML with the kit's class names, no `<style>` and no script. The classes, the graph figure and the `data-part`, `data-bit`, `data-own` and `data-hood` marks behind the outline and Show: "The page kit" in `PROTOCOL.md`, at the root of the board's clone. Read it before writing such a page by hand.
- **A `strip` shows one screen at a time** at the card's full width and whole, never folded: previous and next buttons that wrap, an `n of N` count, the arrow keys while focus is inside it, and a jump row with one entry per screen, ticked once opened and counting its comments, all in a bar that stays in view. Each before is one click away.
- **Give each shot a `thumb`** for its jump-row entry, cut from the top of the shot: a `data:image/png;base64,…` or `data:image/jpeg;base64,…` URL at most 320px wide, 640px tall and 32768 bytes decoded. A shot without one gets a numbered chip; a `thumb` wider, taller, larger or of another type refuses the post, naming the shot.
- **A post or amend carrying a diagram that does not parse is refused**, whether a `mermaid` block or a `mermaid` fence in a `markdown` block, with the engine's first error line per diagram; a fence you cannot fix goes up by value, relabelled as code.

## Posting a rendered artifact

- **Write a generated stage into the render directory and reference it** by absolute path, `{ kind: 'html', source: { path: '/Users/you/Documents/renders/<file>.html' } }`, rather than pasting its bytes. Keep `html` by value for small, readable stages only.
- **A board whose blocks are one `html` block and nothing else is a page board**: the stage renders at viewport size instead of in the content column, and anything beside it silently costs it that layout. **A page board is for an artifact nothing is asked about**; a mock with questions goes up in their round ("Question blocks" below).
- **An artifact is one self-contained file: every script, style, font and image inline or a `data:` URI.** A stage renders in a sandboxed opaque-origin frame, where a relative reference resolves against the board page's URL and silently never loads. One exception: a stage carrying a mermaid class marker gets the board's engine as `window.mermaid` before its scripts run, so it bundles none. Fonts, images and styles stay inline.
- **A video goes inline too**: `<video controls>` with a `data:` source, or a `blob:` URL the stage's own script builds from inlined bytes. An `http(s)` or relative source never loads. Write the `<video>` and its `aria-label` in the markup and have a script set only `src`, or every comment on the video is lost once the mock changes. A stage may carry up to the post's 25 MB, clips and images included; every other block keeps 512 KiB.
- **A stage sizes itself from its own content, never from the viewport**, so no `100vh` anywhere. In a card the frame's height is derived from what the stage reports: it fits the artifact from 120px up to 600px; past that it folds, scrolling inside at 600px under a Show full height bar. A named round's stage is drawn whole at any height, with no fold. Beside a question a stage fills the pane and scrolls inside.
- **A stage spans its card, and from a 1440px window every card is one centred 1100px column**: about 1065px at top level, half that in a compare side, and beside a question the pane's width; under 1440px a card takes the window's width less its margins. A named round has no card: its stages take the whole column, or the window's width under 1440px, and the kit sets the margins inside them. Lay a mock out to fill the width it gets, never at one fixed width.
- **A diagram or a stage carries a Pull-out** button about 36px square in its top-right corner, opening it at full viewport size: keep anything the reviewer must read or press out of that corner. A page board, a named round's own `html` blocks and a picture beside a question have none.
- An `http` or `https` link in a stage opens in a new tab at once; an in-page anchor brings its target into view.
- **Give each `<video>` an `aria-label` naming it.** A comment on a video carries the second it was paused at, as `anchor.time`, and reads like `"Criterion 2 clip in Evidence at 0:07"`.
- **The board sets `data-theme` (`light` or `dark`) on the stage's document, and the stage sits on a light artboard in both themes.** A colorless stage reads in either. To follow the board, condition colors on `data-theme` and paint both halves: a dark palette sets its own background and `color-scheme: dark`, since light text on the artboard cannot be read. `prefers-color-scheme` always reads light inside a stage. A named round's own `html` block has no artboard and needs none of this: the kit colors it for both themes.

## Question blocks

```js
{
  kind: 'question',
  prompt: 'Which timeout does the wait route need?',
  explainer: 'The route holds one HTTP connection open for the whole wait.',
  widget: 'single',
  options: [{ label: '50m (Recommended)', description: 'matches the wall-clock cap' }, { label: '2h' }],
  context: [{ kind: 'code', title: 'The wait route', source: { path: 'src/server.mjs', lines: [40, 72] } }]
  // today: { source: { path } }   how the thing asked about looks now
}
```

- `single`: one choice. The recommended option goes first, labelled "(Recommended)", its reasoning in `description`.
- `multi`: whenever more than one option can be true. Always carry a None option ("None of these", labelled "(Recommended)" when it is): a multi with nothing ticked reads back as `unanswered`.
- `text`: free text, for genuinely open questions; the only widget with no options.
- `rank`: the reviewer orders the options by dragging or with each row's up and down buttons, shown in your recommended order. It is answered by the order it shows, so Defer is the only way to leave it open.
- `choose-between-rendered-variants`: the options are designs to look at. Each option carries `block` instead of `preview`; `choice` comes back as its `label`.

Two to four options read best, and every answer carries a free-text note. **Every option commits to an answer**: never offer a "your call" or "you decide" option, which leaves every recommended pick ambiguous between agreement and delegation.

`explainer` is one to three sentences of markdown under the prompt; `context` is what the reviewer looks up.

**A round that asks shows one question at a time**: the round's other blocks first, then each question on the left with its pictures on the right, one at a time by name: each `context` item, then each option's `block` or `preview`, then `today`. So title each context item, since its title is its name there, and post nothing beside the questions that belongs to only one of them. A mock gets the pane's width, about 800px on a laptop, and every picture opens at full size, where a mock's `data-part` elements, else its headings, are listed as the way through it.

**The blocks before the questions are the part read first**, drawn as one page. Write it in this order:

- First a `markdown` block: its `title` says the point in a few words, its first sentence what the reader settles here.
- Then the drawings, each `mermaid` or `html` with a `title`. A flowchart too wide for the page is laid out again, top to bottom at last; a wide diagram of any other kind scrolls sideways.
- Then a `markdown` block titled "Decided" with a numbered list, a line per decision. What holds unless the reader objects (a default, a fix you took, "comment to veto") is a line there, never a titled block of its own.
- Then the rest, each `markdown` or `code` block with a `title`: it shows as a closed row under that title. Put nothing in one that an answer depends on.

**`today` is how the thing looks now**: `today: { source: { path } }` or `{ html }` on any question, shown under the name Today and never an option. Send it whenever the options redesign something that exists, in place of a "keep it as it is" option's picture.

**A mock and the questions about it share one round**: the mock sits in its question's own `context`, or is the options themselves (`choose-between-rendered-variants`), never a description or a pointer to another round. A page a render skill builds (`/explain`, `/visualize`) is a mock too: when you will ask about it, have the skill hold its own post before it runs, then post its file and your questions as one round yourself (the render skill's own instructions say how to hold its post). Attach `code` only to a question about the code.

## What comes back

```js
{
  board, thread, title, round,
  status,                           // 'posted' | 'submitted' | 'discuss' | 'timeout' | 'abandoned' | 'error'
  answers:  [ { id, round, prompt, widget, status, choice, note } ],
  comments: [ { n, blockId, blockKind, anchor, part?, text, round, createdAt, lost? } ],
  url,
  watch?,                           // a timeout in Claude Code: the answer watch's command
}
```

- **`posted`**: nothing was asked, so `answers` and `comments` hold only owed entries (below).
- **`submitted`**: read every answer, then every comment.
- **`discuss`**: the reviewer chose Discuss. Talk it through in chat, starting from the partial answers; what is still open then goes up as the next round.
- **`timeout`**: no response, not a hang. Say the wait ended and which defaults you are taking. When the packet carries `watch` (Claude Code), run that command as one background call and end the turn; without it (Codex, OpenCode), wait for the reviewer to reopen `url` or move on in chat. **Never silently retry the round.** A later `ask` opens a fresh round rather than amending the dead one. A late answer still reaches you (the watch, the next packet, or `read`) and settles its question.
- **Woken by the watch**: it exits within a minute of the reviewer sending that round, for up to 24 hours, printing the round's packet with `delivered`. Act on its answers and comments once, as that round's: skip it when `delivered` is `true` or you already acted on that round. Reopen what changed and is not yet built, and say what you reopened. A late pick that differs from a default already built, fired or merged goes to the user as a question: undo nothing on your own. Exit 124 (a day passed), 2 (the round was abandoned or is gone) or 3 (the board is down) brings no answer; a later Send is stored, and `read` finds it.
- **`abandoned`**: the board's conversation declared itself over (a `fresh` ask elsewhere) while you waited. No answer in it is a decision, but its comments count. A question that still stands goes to the *current* board, never into this one. A late Send there is stored, so `read` that board later if the question mattered.
- **`error`**: posted, but the wait did not complete, so nothing was answered. Report the message verbatim, name `url`, and stop: the board may already hold the round.

**Branch on each answer's `status`, never on `choice` being non-null:**

- `answered`: `choice` holds the answer.
- `deferred`: `choice` may hold a lean too. A lean is not a decision: track it as an open branch rather than re-asking now.
- `unanswered`: `choice` is `null`. One whose `note` says something is feedback, not a blank: act on the note. A blank is a signal, not a default: say so, and decide with the reviewer whether to proceed without it or drop the branch.

A comment anchored to a block (`blockId`, `anchor`) is feedback on that block, not an answer; address it as its own input. `part` names the part of a mock it is on, as the reviewer saw it: `"Send invites in Next step"`, a section by its heading alone (`"Next step"`), a graph's node `"<graph>: <node> in <section>"`. Without `part`, `anchor.hint` names it, and `anchor.kind` `'block'` is the whole block. One packet is one round: no packet redelivers earlier rounds.

**What no packet has carried is owed to the next packet the same thread returns, once**, tagged with its own `round`: comments on a page board posted without `wait` (or whose wait timed out), and answers sent after a round's wait ended. Any packet can carry them, `timeout` and `abandoned` included, so check `round` on every answer and comment before assuming it belongs to the round you just posted; the same check spots an entry `read` already showed you. A round the watch handed you is spent: no later packet carries it.

**A `mission` join lists `reopened` rounds**, as `binding` does after a takeover: each is a round the mission's last session left unanswered, open again under your session, so its answer is yours, through your next `ask` packet, `read`, or its `watch` run as a timeout's. Until it is answered or closed it holds the mission at needs you, whatever you post after it: `mission({ action: 'close', board, round })` declines one whose question no longer stands, and it stays closed.

## Collecting a late answer

`read`, on the same server (`mcp__claude-board__read` in Claude Code), returns one board: every round, answer and comment on it, each naming its round. A round whose action reads `discuss` means what a `discuss` packet means. It only reads: nothing is marked delivered.

```js
read({ board })   // the URL an ask returned, or the bare board id
```

Call it whenever an answer may exist that no packet handed you:

- on the board an `ask` with `fresh` named in its `Abandoned board: <url>` line;
- after a `timeout` or `abandoned` round, once the reviewer has had time to come back;
- in a new conversation given only a board URL.

It works in a session with nobody watching; only a stopped daemon refuses it.

## When the board is unavailable

`ask` fails loudly and writes nothing, through `isError`, on three triggers: the board is unreachable, the session is headless, or the daemon cannot open a tab. Report the message verbatim, including any recovery command it names, say which trigger fired, then take your own path and say what it costs: off the board, questions lose multi-select, ranking, attached context and comment anchoring. A rendered artifact loses only its trip to the board: it is a file on disk, so `open` it and say where it is, because nothing else points at it.

## When questions go to the board

Questions go to the board where your session's own rules send them there; elsewhere, ask where those rules say. Where they do, every question goes through `ask`, a lone follow-up and a plain yes/no included: one question is a round of one, and an in-chat question popup is the fallback only while the board is down, under "When the board is unavailable" above. A session whose own rules forbid that popup, a mission session among them, stashes the question as those rules say instead.
