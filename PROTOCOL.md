# PROTOCOL — shared contract for `claude-board`

The wire contract: the shapes on disk, the routes that move them, and what each side refuses.
`SECURITY.md` owns the rationale behind the gates; this file owns the enumerated rules and the
tables. `skills/claude-board/SKILL.md` is the prose manual a caller reads.

**Changing this file:** changes are additive. A shape that is not here gets a new field, added
here in the same commit that uses it. Do not repurpose or rename an existing field. Removing
one takes an ADR that names the field and every consumer moved off of it — ADR 99 (the
packet's `resolved`, redundant beside `lost`) is the shape of that exception.

## Layout

| module | what it owns |
| --- | --- |
| `bin/daemon.mjs` | the HTTP server's entry point |
| `bin/mcp.mjs` | stdio MCP shim, one per Claude session |
| `bin/authorize.mjs` | the recovery command: mint a handoff and open the browser |
| `bin/track.mjs` | a work's track from the command line: `set`, `step` and `show` over the track routes ("The missions routes") |
| `bin/away.mjs` | away on, off, status, and the one-time link that signs a device in (ADR 158) |
| `bin/launcher.c` | launchd entry point, compiled by `install.sh` into a signed app bundle that forks the daemon, so macOS TCC has an application of ours to attribute its file reads to. Also the two C functions both native click surfaces share: the board-URL scanner (`cb_is_board_url`) and the tab surfacer (`cb_surface_tab`) |
| `bin/notify.m` | the bundle's `--notify` mode: one native notification, posted natively rather than through `osascript`. Its click serves the board through `cb_surface_tab` (`bin/launcher.c`), which does spawn `osascript` — to raise the tab the board is already open in rather than open a second one (ADR 93) |
| `bin/menubar.m` | the bundle's `--menubar` mode: the macOS status item, forked beside the daemon as a second child of the launcher (ADR 72) |
| `src/store.mjs` | board and mission JSON persistence: read, write, list, search, prune, and the board summaries, which the daemon reads ahead, a file at a time, once it listens |
| `src/board.mjs` | the model: id minting, block normalisation, rounds, packet assembly |
| `src/picture-link.mjs` | one picture's address on its board's page, and the page's half that shows what it names, in its place |
| `src/round-name.mjs` | `nameOfRound`: whether a round is a go page or a landing, by the name its post gave it or, without one, by what it asks and how its title ends. Pure and self-contained, so a page's script can carry it |
| `src/mission-pages.mjs` | what each round holds by name (pictures, parts, how it stands) for the board summaries, and `missionPages`: a mission's go page, landings, pictures, questions and rounds over every board it links. Pure |
| `src/outline.mjs` | the outline beside a board's page and a front page: `outlineModel` over a mission's view and its pages, `outlineMarkup`, and `makeOutline`, its half in the page, which follows the reader and reads it again |
| `src/rounds-list.mjs` | the list of rounds: `roundsListModel` over the same pages the outline is drawn from, every round newest first with what was answered on it, `roundsListMarkup`, `roundsBar`, the button that opens it and the yellow one beside it, and `makeRoundsList`, its half in a board's page |
| `src/left-round.mjs` | the rounds a tab left, in its `sessionStorage` (`keepLeft`), and which round the yellow button leads back to (`roundToReturnTo`, pure) ("A round that asks") |
| `src/markdown.mjs` | markdown -> HTML + anchor extraction; runs in node and in the browser |
| `src/anchor.mjs` | element-level (`dom`/`mermaid`) anchor path and hint logic, pure. `src/ui.mjs` carries a duplicate as plain functions, since the served page has no import graph at runtime |
| `src/resolve.mjs` | content-by-reference resolution and sha snapshotting |
| `src/render.mjs` | board JSON -> complete HTML page (pure function) |
| `src/indexpage.mjs` | the two home views and a mission's front page under one top bar: Flow at `/` and `/flow`, and the Boards view at `/boards` with its search |
| `src/one-at-a-time.mjs` | one read out at a time with one more owed, the guard of every page that reads again on a push |
| `src/boards-list.mjs` | the Boards view's list: every mission, open or finished, then every board outside one, and what a search finds and shows of them (`src/index-rows.mjs` keeps its rows between polls) |
| `src/topbar.mjs` | what the top bar says beside its switch: what only the PM can move (`onPm`), the missions an agent works on now, and Flow's lines under it |
| `src/front-page.mjs` | a mission's front page, its parts drawn by the server and swapped by the page script as they move, its go page's first graph drawn by the page with the vendored engine; and the round a mission opens on |
| `src/mission-acts.mjs` | what a page does to a mission's session: Stop, a comment, Check again |
| `src/flow.mjs` | Flow's markup, drawn alike by the server and the page script: On you, a card for each thing only the PM can move with its button and Done; a line for every other open mission and hand-started session, its steps on a fixed grid with the arrows between missions, or its four marks; the waiting, parked and stalled ones folded; the legend |
| `src/mission-marks.mjs` | the four marks of a mission with no steps (`missionMarks`): Questions, Go page, Build, Landing |
| `src/missions.mjs` | the missions ledger: the writable fields and their caps, the track and its steps' readings, the derived view (`view`, `live`, `actions`, `track`), the launch check and its caps, sessions, orders, board links |
| `src/mission-watch.mjs` | the daemon's 30-second read of every mission: publishes the derived changes no write made, and speaks one batched notification a minute (ADR 128) |
| `src/server.mjs` | the `node:http` daemon: routes, SSE, the four gates below |
| `src/stranded.mjs` | the stranded rule: a board no Watcher is looking at, carrying an awaited round or a Suppressed board's own first round, gets one banner per absence, after a grace. Persistence, grace timers and the click-serving child's lifecycle, all behind `createStrandedWatch` |
| `src/secret.mjs` | the two credentials: the local secret and the browser session cookie derived from it, shared by the daemon and the shim |
| `src/handoff.mjs` | single-use, short-lived browser handoffs, for a loopback name or the away name, `recoveryCommand()` and `awayCommand()` |
| `src/mint-handoff.mjs` | the one call to `POST /api/handoff` the commands share, and the JSON POST under it, which the demo shares too |
| `src/away.mjs` | the away setting: reading, writing and removing its file, and the one name it holds |
| `src/signin-link.mjs` | the sign-in link: its store, the checks on what it may start, the detached start, its two pages |
| `src/ui.mjs` | client-side script for the board page, exported as a string |
| `src/question-page.mjs` | a round that asks, one question at a time with its pictures beside it ("A round that asks"): which rounds do, what the pictures are, how the part read first is drawn, the layout and its page script |
| `src/drafts.mjs` | the browser's own copy of what is made on a round and not sent ("Unsent answers") |
| `src/came-from.mjs` | the views that led a tab to the one on screen, which a Send goes back along ("A round that asks") |
| `src/copy.mjs` | the copy button on a code block, a code fence and a command to run: its markup and the page's half of it |
| `src/styles.mjs` | page CSS, exported as a string |
| `src/kit.mjs` | the page kit: the colours, type, marks, copy buttons and graph style of a named round's stages ("The page kit"), and the keys a stage may send |
| `src/stage-marks.mjs` | what a stage names in its own html (parts, Show steps, headings, figures, graphs, the source of its first graph), read from the stored page, the join of a stage's reported positions to those names, and a comment's `part` (`partShown`) |
| `src/show.mjs` | Show: a named round one part at a time over the whole screen ("Show"): its button, what it walks, its page script and its rules |
| `src/full-size.mjs` | full size: a question's pictures or a strip's screens over the whole window ("Full size"): its controls, its page script and its rules |
| `src/fading-edges.mjs` | the fade at the edge of a graph or a code block that scrolls sideways, and at the foot of a tall part in Show, where more lies beyond it: its rules, and the script that keeps them true |
| `src/over-page.mjs` | what those two and the question page share: a row of named buttons, and a place on the page held while it settles |
| `src/comment-box.mjs` | the comment box beside the part of a mock or diagram it is about ("Comment mode and the comment box"): where it stands (`placeBox`) and its page script |
| `src/pins.mjs` | where the numbers of the comments on one mock or diagram stand over it (`standPins`) |
| `src/comment-stops.mjs` | comment mode by keyboard: what a press would comment on, in a stage and a diagram, as stops of the Tab key |
| `src/icon.mjs` | the stroke icon the outline, the question page, full size, Show and the front page draw theirs with |
| `src/theme.mjs` | client-side theme selection: storage key, `THEME_CHANGE_EVENT`, the pre-paint boot script, the control's markup |
| `src/patch.mjs` | pure board-JSON diff (added/changed block ids, rounds now sent), imported by the checks AND spliced verbatim into `src/ui.mjs` via `computeBoardPatch.toString()` |
| `src/badge.mjs` | pure, DOM-free facts about a round: the badge's label, `isPageRound`/`questionBlocks`, and the whole *Awaited* predicate family (`roundIsAwaited`, `closeLapsedAwaitedRounds`, the countdown and pill text). Imported by the store, the server and the index AND spliced verbatim into `src/ui.mjs`, so both sides answer "is anyone listening" from one definition |
| `src/lens.mjs` | the view math of a diagram's zoom and pan at full size, pure |
| `src/prose-check.mjs` | the prose-vs-shim checker (below). Ships from `src/` so a caller outside this repo can import it |
| `src/cues.mjs` | the cue vocabulary: the closed set of legal cue values, enumerated live from BOTH sound directories (`/System/Library/Sounds` and `~/Library/Sounds`, ADR 20) plus `"None"`, memoised on a 5-second TTL |
| `src/pomodoro.mjs` | the global pomodoro clock: the pure boundary rule, the pomodoro day above it (05:00 to 05:00, ADR 67), the document's shape on disk, the impure shell the daemon boots. Absolute deadlines, so a restart is invisible and a deadline slept through expires silently |
| `src/pomodoro-widget.mjs` | the timer's server-rendered markup for the index page; its client half extends `src/indexpage.mjs`'s script by concatenation |
| `src/notify.mjs` | one native notification per interval boundary, carrying that phase's cue. The bundle's own executable in `--notify` mode inside `claude-board.app` (ADR 19), `osascript` only on the no-launcher clone install; message text and cue both come from closed-set lookups, a round's folder name and a missions batch's line each passing a filter first (ADR 56, 128) |
| `skills/claude-board/SKILL.md` | the manual for the `ask`, `read` and `mission` tools, and the only prose statement of this protocol a caller reads. `install.sh` copies it to `~/.claude/skills/claude-board/` (ADR 11); `test/check-skill-prose.mjs` binds it to the live shim |
| `test/check-*.mjs` | the suite; `test/run.mjs` carries an explicit list of them rather than globbing, so a new check runs only once its filename is added there |

Zero *installed* dependencies: no `npm install`, no `node_modules`, no bundler, no build step;
ESM (`.mjs`) throughout. `marked`, `prismjs` and mermaid are vendored as pinned, digest-guarded
source under `src/vendor/` (ADR 62); `marked`/`prismjs` run server-side at post time, mermaid
client-side at view time, from the daemon's own origin rather than a CDN.

## Paths

The store root is `CLAUDE_BOARD_HOME`, defaulting to
`~/Library/Application Support/claude-board`. Unlike the other env vars here, this one is
user-facing configuration as well as the seam the checks run against.

```
$CLAUDE_BOARD_HOME/boards/<boardId>.json    the board document, the only mutable truth
$CLAUDE_BOARD_HOME/pages/<boardId>.html     emitted projection, openable with its folder
$CLAUDE_BOARD_HOME/pages/ui-<hash>.js       the shared client script a page names
$CLAUDE_BOARD_HOME/pages/styles-<hash>.css  the shared stylesheet a page names
$CLAUDE_BOARD_HOME/pages/mermaid-<hash>.js  the shared diagram engine, named by ui.js
                                             rather than by any page (vendored, ADR 62)
$CLAUDE_BOARD_HOME/pages/<boardId>/<name>   an image pasted into one of the board's answers
                                             or comments, or a strip shot's `thumb`, `<name>`
                                             the first 16 hex of its sha256 then `.png`,
                                             `.jpg`, `.gif` or `.webp`
$CLAUDE_BOARD_HOME/pomodoro.json            the pomodoro clock and its settings (ADR 8)
$CLAUDE_BOARD_HOME/missions/<key>.json      one mission record (ADR 123), see "The missions
                                             routes" below
$CLAUDE_BOARD_HOME/spin-down.json           the spin-down flag, present only while it is on,
                                             see "The spin-down routes" below
```

A page does not carry the client script or the stylesheet; it *names* them, as a bare
sibling filename hashed from their contents (ADR 70). The diagram engine is a third such
sibling, loaded the same content-addressed way, but named only by `ui.js` rather than by
any page's own markup — a board loads it on demand, when it actually has a diagram. A bare
name is the one reference that resolves the same served (`GET /b/<name>`, the daemon's shared-asset
static route) and opened from Finder (the file next to the page), so an archive still opens
with the daemon stopped — as long as its folder travels with it. The assets are append-only:
changing any payload mints a new name and leaves the old file untouched, so a page written a
year ago keeps loading the exact bytes it was rendered against. Pages already on disk before
this split keep their inlined copies forever; nothing rewrites a written archive.

`pomodoro.json` is the one thing here that is not a board, and the one thing `uninstall.sh`
removes from this directory — by exact name, never a glob. It is configuration this repo
authored (a deadline, a break length), not review history the user accumulated. See
`src/pomodoro.mjs` for the document shape. Uninstalling therefore still leaves the whole
store in place; that has not changed.

Nothing in this directory expires. No read, no daemon start and no timer has ever removed
a board, and none does now. What does exist is a **prune**, fired by hand from the
settings panel on the index (`POST /api/store/prune`, ADR 71): it deletes every board
older than a window the caller names — document, emitted page and image folder together — and then any
shared asset no surviving page or asset still names, and every mission record whose `retiredAt`
is at least 30 days old (ADR 123). The window has no default; a prune that does
not name one is refused. This is the only thing in the system that ever deletes a board,
so how long a board survives is the reader's decision and nothing else's.

Daemon listens on `127.0.0.1:7391` (`CLAUDE_BOARD_PORT` overrides, for the checks), with away on too.
Non-daemon callers (shim, demo, authorize, away) resolve the port as `CLAUDE_BOARD_PORT`,
else the port record install.sh writes beside the secret, else 7391 —
`daemonPort()` in `src/secret.mjs`. The daemon itself never reads the record:
launchd's plist environment is the one authority for what it binds.

## Identifiers

`th_<8 lowercase hex>` for threads, `b_<32 hex>` for boards, `q1` / `c3` / `m2` … for blocks
(kind letter + ordinal within the board, stable once minted). Comments are numbered `1..n`
across the whole board — that number is what appears in the pin.

The board id is 16 bytes; reads are gated, so it is defence in depth rather than the only defence.
A thread id is 4 bytes: an index label that authorises nothing.

A block id is **unique across the whole board**: `board.answers` is keyed by it, so a duplicate
is not a cosmetic clash, it is the agent being told an answer the reviewer never gave. A
caller-supplied `raw.id` is legitimate only on the amend "replace this exact block" path, and is
refused unless it (a) matches the minted shape, (b) carries the kind letter of the block it
names, and (c) is either unused or names a top-level block of the round currently being amended.
`addRound` refuses every id already on the board.

Kind letter, one per block kind (`m` is taken by mermaid, so markdown uses `d` for document):

```
question -> q     markdown -> d     mermaid -> m
code     -> c     html     -> h     compare  -> x
strip    -> s
```

## Board document

```js
board = {
  id, thread, title,
  cwd,                              // project directory of the session that owns the thread
  createdAt, updatedAt,             // ISO 8601
  state,                            // 'open' | 'submitted' | 'discuss' | 'timeout'
  rounds: [ { n, postedAt, status, sentAt, title, page?, action?, awaited, awaitDeadline, movingDeadline?, abandonedAt?, reopenedAt?, declined? } ],
                                     // status: 'open' | 'sent' | 'abandoned'
  blocks: [ Block ],                // every block of every round, in display order
  answers: { [questionBlockId]: Answer },
  comments: [ Comment ],
  mission?,                         // the mission key a post named (ADR 123)
  session?: { pid, procStart, id }, // the agent session that first posted (ADR 131); id null
                                     // until the session watcher lists that process
}
```

Answers are keyed at board level rather than nested in rounds; every block carries its own
`round`, which is what the board's pages group by (ADR 42: a round is a page, reached from
the outline on its left). `status` goes `open` → `sent` on
submit and nothing else moves it, so a round that asks nothing — an artifact page, which is not
sendable at all (ADR 35) — stays `open` for the life of the board, and more than one round can be
`open` at a time. "The open round" always means the latest one (see `POST /api/board` below). A round's `action` (`'submitted'` |
`'discuss'`) records that round's own outcome, which a later round's `addRound` cannot
overwrite the way it resets `board.state` to `'open'`.

**`status: 'abandoned'`** (ADR 69) is the third and last way a round closes: the conversation
that owned the board declared a boundary (`fresh` on `ask`, "MCP surface" below) and walked away,
so `POST /api/board/:id/abandon` closed every round still open on it. It is deliberately neither
of the other two outcomes. A submit would record that a human answered, and nobody did; a lapse
(`awaited: false`, `status: 'open'` — see below) would leave the round advertising itself as open
on a board nothing will ever post to again. `awaited` goes `false` with it, `sentAt` stays `null`,
no `action` is recorded (so nothing reads it back as an answer), `awaitDeadline` is left exactly
as minted, and `abandonedAt` is the ISO stamp of when it happened. Every reader that asks whether
a round is open asks `status === 'open'`, so an abandoned round drops out of the send bar, the
index badge, the "rounds left" count and the stranded rule with no rule of its own. **A round
written before this state existed carries only `open` or `sent`,** and reads identically.

**Neither an abandon nor a lapse is final on a mission's board** (ADR 151). When a session binds
in place of the one that asked, the round is reopened in place: `status: 'open'`, `awaited: true`,
`awaitDeadline` one wait from then, `reopenedAt` stamped and `abandonedAt` dropped, its number,
blocks and comments as they were ("One board per mission" below). `declined: true` marks a round
its session closed by number, which no hand-over reopens.

**Round `title`.** Every round carries the `title` of the post that created it — `ask` requires
a non-empty one on every call. `createBoard` seeds round 1's from the board title, `addRound`
takes the post's (falling back to the board title), and `amendRound` may refine the open round's
but never blanks it. The header and the browser tab show the title of the round on screen, and the
board's own where a round stores none; `src/render.mjs` renders it in the round heading too:
`Round 2 · fix/some-branch`, plus ` · sent` once the round is out.

**Round `page`** is `'go'` (a go page: the plan the reviewer signs off before a build) or
`'landing'` (the finished work before its merge), stored when the post named its round and absent
otherwise. On the wire it is a field of a block (`POST /api/board`, below), and no stored block
keeps it. An amend that names no page keeps the round's; one that names a page sets it.

A round that stores none is read, whenever it was posted (`nameOfRound`, `src/round-name.mjs`): it
is a go page when a question in it carries `action: 'fire'`, a landing when one carries `'merge'`,
and else by its title's end: `: ready to build` or `: building` for a go page, `landing brief` for
a landing, with a number, a short note after a comma or one in brackets behind it (`landing brief
2, your preview`). `named` is true only for a stored `page`, so a reader can tell the two apart.

`missionPages(mission, summaries)` (`src/mission-pages.mjs`) reads every round of every board a
mission links, each once, as `{ go, landings, landingCount, pictures, questions, rounds }`. A round there has
`board`, `n`, `href` (`/b/<board>#round:<n>`), `title`, `postedAt`, `sentAt`, `page`, `named`,
`asks`, `asked`, `open`, `answered`, `closed`, `discussed`, `waiting`, `owed`, `awaited`, `pictures` (`[{ name, block, at? }]`) and `parts`
(`[name]`). `waiting` is a round still open that asks; `owed` one of those whose answer is owed, its
session's newest on the board or one a hand-over reopened (`owedRounds`, `src/badge.mjs`). `closed`
is a round its session closed unsent (`abandoned`), `discussed` one sent by Discuss in chat, and
`asked` its questions in order as answered, `[{ widget, status, choice, noted }]`, `noted` where a
note or a pasted picture came with it.
`go` is the newest go page; `landings` run oldest first, each with `work`, what its title names (the
text before `landing brief`, else before the first colon), `landing`, its number in the
mission, and `brief`, its number in that landing: a brief whose title is numbered 2 or up, or one
posted before the last landing on the same work got its yes, belongs to that landing. `landingCount`
is how many landings those briefs are of. A part is a
stage's `data-part` or the title of a block that is no stage. A picture is a strip's shot, a
diagram, a `mermaid` fence in a text, a rendered option or compare side, a titled stage beside a
question or on its own (never a go page's or a landing's own stage, nor one with a `data-part`), or,
in a stage, a `figure` with an `aria-label`, whose name ends at the label's first full stop, and a
`.mermaid` graph outside one. `block` is the block holding it, a strip for its screens, and `at` which
of them, from 1: a strip's screen, a stage's figure or loose graph, or a text's fence. One nobody named
is `Graph 2` or `Picture 2` by its place in the round. A name the round already has takes a number (`Today 2`). `missionPages`' own
`pictures` add `board`, `n` and the picture's `href`.

**A picture's address** is `/b/<board>#picture:<round>:<block>`, with `:<at>` behind it for a strip's
screen, a stage's figure or a graph in a text (`src/picture-link.mjs`), and every name in the outline's Pictures links to
it. The page flips to the round and shows the picture in its place: the strip at that screen, the
question with that picture beside it, a graph or a comparison's side under the header, a figure
brought up by its stage (`picture`, "Parent → stage"), the last two ringed for a moment. It is
brought back for four seconds as what stands over it is drawn, until the reader moves. A block the
round no longer holds shows the round. A press inside the board adds a step to go back through, save
one on the question page already on screen, and the page left behind names its round in its address
first, so Back finds it. Pictures of one name in two rounds say which round.

**Round `awaited` / `awaitDeadline`** (ADR 45, 47, 157; CONTEXT.md "Awaited"). `awaited` is a
boolean, always present on a round minted by `createBoard` or `addRound`: `true` when the
round carries a question block anywhere in it (top-level, or nested in a question's
`context` or a `compare` side), or when it is a page board — one `html` block and nothing
else (ADR 33) — posted with `wait: true` (`POST /api/board`, below). It is the one property
behind three surfaces: it is what makes a round sendable at all beyond ADR 35's carve-out,
what the index's "N rounds left" badge and the tab mark count, and what gates the SSE
arrival mark and the daemon's Stranded banner. `awaitDeadline` is `null` when `awaited` is `false`, otherwise the ISO
8601 instant `postedAt` plus the wait timeout in effect when the round was minted (default
50 minutes, `CLAUDE_BOARD_TIMEOUT_MS` — the same clock `GET /api/board/:id/wait` enforces,
below) — stamped at mint time and never recomputed by an amend of the same round, unless the
round carries `movingDeadline` (below).
`wait: true` on a round that already carries a question is **ignored, not refused**: the
round is awaited by its question either way and the deadline is identical either way, so
the flag asks for the state the round is already in. It stays the two routes above; `wait`
never becomes a third.

**Round `movingDeadline`** (ADR 145) is `true` on an awaited round minted by a post that carried
`movingDeadline: true` (`POST /api/board`, below): the poster waits to the round's stored deadline,
so the reviewer's activity on the round may move it (`POST /api/board/:id/activity`), and so does
the poster asking again: an amend of the round, or a retry answered from its `requestId`. Then
`awaitDeadline` is the instant of the last restart plus the wait timeout, or `postedAt` plus it
when nothing restarted it; a wait the 24-hour ceiling ends (`GET /api/board/:id/wait`, below) sets
it to that instant, so the round stops being awaited. A restart that would move it by less than a
minute (a fortieth of the wait, when the wait is shorter than 40 minutes) is not made, so the
deadline can sit up to that much short of a full wait; the countdown reads in whole minutes. It is
absent everywhere else, a round nothing awaits and a round from a poster that waits on a clock of
its own alike, and such a round's deadline is never moved.

**`answersDelivered`** (ADR 107) is a daemon-only ledger beside the rounds: the round numbers of
this board whose answers a packet has actually carried out, ascending. It is what makes the
packet's second exception decidable — a `sent` round missing from it is owed to the next packet
the thread returns — and it is written only when a packet naming that round has genuinely left,
never at submit time and never at mint time. Like `strandedBanner` and `suppressed` it is stripped
from everything a client sees, and for a sharper reason than either: it is written on a wait's own
`finish` with no re-render beside it, so a per-round flag would make the served page disagree with
`pages/<id>.html` on every wait that resolves. **A board written before this field existed carries
no key at all**, which is not the same as an empty one: the first packet that touches such a board
adopts whatever it has already sent as delivered and writes the key, so a thread in flight across
an upgrade is not handed its whole answered history at once.

**`awaited` comes back off when the deadline passes** (ADR 50). `closeLapsedAwaitedRounds`
(`src/badge.mjs`) is the only writer that clears it, and `readBoard` (`src/store.mjs`) — the
choke point every reader of a stored board goes through — applies it on every read, so a round
whose wait has died reads back `awaited: false` without any surface needing a clock of its own.
`awaitDeadline` is deliberately left in place as the record of when the wait died; `status`
is not touched either, so a lapsed round is `{ status: 'open', awaited: false }` and the
deadline is what distinguishes it from a round that was never awaited at all. The flip is
persisted opportunistically (the daemon's own `/wait` timeout branch writes it; otherwise it
rides the board's next write), so a reader may see it before disk does — never the reverse.
`amendRound` never touches either field, and the daemon's amend path moves `awaitDeadline` only on
a `movingDeadline` round (above): a round is only ever amendable while it already
carries a question (see `POST /api/board` below), which means it was already `awaited: true`
the moment it was minted. **A round persisted before this pair of fields existed carries
neither key at all** (`undefined`, not `false`) — `roundIsAwaited(board, round)`
(`src/badge.mjs`) is the one shared predicate every reader of `awaited` uses instead of a bare
field read, precisely for this case: it reads `r.awaited` directly when it is a real boolean,
and for exactly a legacy round falls back to the old shape-based inference (a question block
anywhere in the round) that decided the same question before this pair of fields existed. The
undelivered-comment drain path (`src/server.mjs` `drainUndeliveredComments`), the index badge
and tab mark (`src/indexpage.mjs` `openAwaitedRounds`), and the SSE arrival favicon mark
(`src/ui.mjs` `markPendingRound`, spliced from the same `src/badge.mjs` source) all read it —
one definition, so a board already on disk keeps its exact prior behaviour on every one of
these surfaces rather than any single one of them reading a legacy round as suddenly
unawaited.

### Blocks

Every block has `{ id, round, kind }` and may carry the card fields (`Card` below). Content blocks
additionally carry the resolved snapshot — `text` (`html`, for an `html` block) and `sha` —
written once at post time and never re-read.

```js
{ kind: 'markdown', source: Ref|null, text, sha, html, anchors, error? }
{ kind: 'mermaid',  source: Ref|null, text, sha, error? }
{ kind: 'code',     source: Ref,      text, sha, lang, error? }
{ kind: 'html',     source: Ref|null, html, sha, error? } // path-only source: `lines`/`section` refused
{ kind: 'compare',  left: { label, block }, right: { label, block } }
{ kind: 'strip',    title, shots: [Shot] }   // top level only; 1 to 60 shots; drawn as a viewer
{ kind: 'question', prompt, explainer?, explainerHtml?, context: [ContentBlock], widget, options: [Option], today?: HtmlBlock, action? }

Ref    = { path, section?, lines? }               // lines is [from, to], 1-based inclusive
Option = { label, description?, preview? }                  // every widget except the one below
       | { label, description?, block: ContentBlock|null }  // widget 'choose-between-rendered-variants' only
widget = 'single' | 'multi' | 'text' | 'rank' | 'choose-between-rendered-variants'
Shot   = { title, summary?, summaryHtml?, thumb?, after: HtmlBlock, before: HtmlBlock|null }  // thumb: an image <name>, posted as a PNG/JPEG data URL
Card   = { title?, status?: { label, tone }, summary?, summaryHtml?, details?, detailsHtml?, detailsLabel? }
tone   = 'good' | 'warn' | 'bad' | 'neutral'   // Card on any block, anywhere; a question refuses title, status and summary
```

A markdown block's `anchors` is markdown's own slug index for headings and top-level list items
(`kind: 'md'`, `ref`, `label`) — stored state that backs the `id` attributes in the emitted HTML,
and a different vocabulary from the comment `Anchor` below.

**A `strip` draws as a viewer** (ADR 163): one shot's after stage at a time at the card's full
width and whole, never under the 600px fold nor scrolling inside; previous and next buttons that
wrap at both ends beside an `n of N` count; the left and right arrow keys step screens while focus
is inside the viewer; and a jump row, one entry per shot in order, each its `thumb` or else a chip
with its number, the current one marked, ticked once opened in this tab and counting the comments on
its after and before. The buttons, the count and the jump row are one bar above the screen, in view
while any of the strip is. A shot's before stays folded under a Before click and its note folded.
Under the phone breakpoint it is the same viewer, its jump row numbers alone.

**`thumb`** is optional per shot: a `data:image/png;base64,…` or `data:image/jpeg;base64,…` URL
whose decoded bytes are at most 32768 and whose size, read from the PNG's `IHDR` or the JPEG's
frame header, is at most 320px wide and 640px tall. The board cannot draw a small picture of a
page, so the poster sends one. A post whose `thumb` is another type, larger, wider, taller, or
bytes that are not the image its URL claims is refused whole, naming it as `shot <n> of strip
block <id>`. Its bytes are written beside the board at `pages/<boardId>/<name>`, as a pasted
image's are, and the stored shot's `thumb` is that `<name>`; the jump row draws it as
`<img src="<boardId>/<name>">`, served and from Finder alike, so neither the board file nor the
page carries it as base64. A shot without one, a shot stored before the field existed included,
draws as its numbered chip, and so does a stored `thumb` that is not an image name. A downloaded
round leaves the jump row out, thumbnails with it.

**`error`**: when a block carries `source` and `src/resolve.mjs` fails to resolve it (missing
file, out-of-range lines, section not found), the block holds the failure where its content
would be — `text` (`html`, for an `html` block) is `''`, `sha` the hash of the empty string, and
`error` a human-readable reason the page renders in place of the content. **A post carrying one
is refused whole** (ADR 112; see `POST /api/board` below for the refusal and its message), so a
new round never lands with this field set: it is what an already-stored board carries, and what
the page renders for a board minted before that rule. A block with no `source` never sets
`error`.

**`mermaid` blocks and `mermaid` fences in `markdown` are diagram input:** one that does not
parse refuses the whole post (ADR 117; see `POST /api/board`), including a diagram over the
page's own 50,000-character limit, while an engine failure that is not a parse failure fails
open.

**`html` may carry a `source`** (ADR 7), for an agent that renders a real page to disk rather
than re-emitting the bytes as generated tokens. It resolves through the same reader, confinement
and refusal behaviour as `markdown`, `code` and `mermaid`, under the html cap of 25,000,000 bytes
in place of their 512 KiB (ADR 121). It is the one
exception to what a `Ref` may carry: `lines` and `section` are refused, naming markup slicing as
the reason, and refuse the post with them. Cutting text at a line boundary still yields text;
cutting markup yields unclosed tags and orphaned `<style>`.

**An `html` stage may carry video**: a `<video controls>` whose source is a `data:` URI in the
stage's markup, or a `blob:` URL the stage's own script builds from inlined bytes, inlined like
every other stage asset. The `<video>` and its `aria-label` are written in the markup, and a
script sets only its `src`: the daemon resolves a comment against the stored markup while the stage
names the live element, so a comment on a video or a label a script creates is found only until the mock changes ("Answers, comments, anchors"). The page policy's `media-src data: blob:` admits those two and nothing
else, on a live board and on an archive opened from disk alike: no route serves media, and an
`http(s)` or relative source loads nothing. The clip counts toward the caps every stage lives
under (ADR 121): 25,000,000 bytes per `html` block, by value or by reference, and the same
25,000,000 across every `html` block in one post, each a 400 naming the cap; and 25,000,000 bytes
per request body, past which the daemon reads the body through, stores nothing and answers 413
naming the limit and the size it read. That holds up to 100,000,000 bytes: past it the daemon cuts
the connection with no answer, and the MCP shim refuses such a post before sending any of it, with
the same too-large message and nothing to restart. Every other block keeps 512 KiB.

**`explainer`** (ADR 111) is the question's own one-to-three-sentence lead-in: markdown by value,
optional, bounded by the same by-value cap as `prompt`, rendered as plain prose directly under the
prompt and ahead of the options. A caller sends `explainer`; the board stores that source verbatim
and stores the rendered markup beside it as `explainerHtml`, the same `text`/`html` pair a
`markdown` block keeps. Both fields are absent, not empty, on a question that carries none, and
that question renders with the prompt alone on its head row. It is a separate field from `context`
because the two sit in different places: the explainer stands under the prompt, while `context` is
what the reviewer looks up, shown beside the question ("A round that asks" below).

**`today`** is how the thing asked about looks now: an html block, its `kind` optional, posted as
`{ source: { path } }` or `{ html }` and stored like an option's own block: a block id, a `sha`,
the post's 25 MB counted with every other stage's. The page shows it with the question's other
pictures under the name Today. It is never an option, so no answer names it, and it is commentable.
Any other kind is a 400 naming the question, and a question that sends none stores no field.

**Card fields** give any block the shared card look: a title line, a status chip at the card's
right edge, one line of summary under the title and a details body folded closed. Each is
optional, on every block kind wherever it sits (top level, a compare side, a question's `context`,
a rendered-variant option's `block`), and absent, never empty, when not sent; a `null` counts as
not sent, and a board stored before these fields existed renders with them absent.

- `title`: plain text, 1 to 200 characters after trim, stored trimmed.
- `status`: `{ label, tone }`, the label plain text of 1 to 40 characters after trim, the tone one
  of `'good'`, `'warn'`, `'bad'` or `'neutral'`. A verdict goes here.
- `summary`: markdown by value, 1 to 600 characters after trim, stored trimmed beside its rendered
  `summaryHtml`.
- `details`: markdown by value under the same by-value cap as `prompt`, stored as sent beside its
  rendered `detailsHtml`, the same source/markup pair `explainer` keeps. The page folds it closed.
- `detailsLabel`: the fold's label, plain text of 1 to 60 characters after trim, only beside
  `details`; the page says "Details" without it.

A `question` refuses `title`, `status` and `summary`: its prompt is its title, its answer state
(Answered, Deferred) its chip and its `explainer` its summary. It may carry `details` and
`detailsLabel`. A field of the wrong type, empty or past its cap, a `detailsLabel` without
`details`, or a refused field on a question is a 400 naming the field, and the post stores nothing.
A ```` ```mermaid ```` fence in `summary` or `details` is diagram input like any other (ADR 117).
An amend into the open round stores them the same way.

**`action`** is `'fire'` or `'merge'`, on a `single` question only, and absent on one that carries
none: the question's yes is option 0, and while its round, its board's newest, waits on an
answer, the mission whose board it is links to that round from Flow and its front page, as to any
round it waits on: `/b/<id>#round:<n>`, which opens the page at its top, never at the question, so
it is read before it is answered. (`/b/<id>#question:<round>:<question id>` opens a round with that
question on screen and the focus on it.) A `fire` question answered yes, from the
page or a relay, records `fire` on the mission (the submit route below), unless its
round carries a note or a comment. Any other
value, or an `action` on another widget, is a 400.

**A widget outside the union is a 400**, not a silent fallback to `single`: an unrenderable
widget produces a question with no control, which Send then reports back as `unanswered`, so the
agent misreports an unanswerable question as "the reviewer left it blank". A
`single`/`multi`/`rank`/`choose-between-rendered-variants` question with zero options is a 400 for
the same reason; `text` needs none.

**An option with no label is a 400**: on every widget but `text`, each option is an object whose
`label` is a string with more in it than whitespace. A missing, empty or whitespace-only label, one
that is not a string, or an option that is not an object (a bare string, `null`) refuses the post or
amend, which stores nothing, with `option 2 of question 1 has no label`: the option's place in its
question and the question's among the post's questions, both from 1. `text` draws no options, so any
it carries go unchecked, and a `compare` side's `label` may be blank.

**`choose-between-rendered-variants`** is the one widget whose options are not `{ preview }`
strings: each option's `block` is a real content block of any kind, normalized the same way a
`compare` side's own `block` is — same `normalizeBlock`/`resolveBlockId` path, the same shared id
ledger a post's other blocks compete against, so it mints a real, unique block id rather than an
inert string, and renders through the same dispatch. The answer shape does not change: `choice` is
still the picked option's `label`, a plain string, identical to `single`.

Where a round shows its questions one at a time, an option is a plain button and its block a picture
beside the question, no part of anything a click could pick, so a mock there scrolls and takes a
comment as one in a context does. In a go page's or a landing's flow the option is a card around its block:
its `html` stage is rendered non-interactive (`pointer-events: none`), so a click over the
visible mock reaches only that card, which is the sole thing that can record a pick
(`SECURITY.md`). A click on a `mermaid` option picks it too, on a node as beside one, with comment
mode on as off (ADR 186). A comment on a part of either is made at full size, where the
picture is live: open it from its Pull-out with Comment off, since the mode hides the Pull-out, and
press Comment there. The comment list and the comment box render in the parent document,
so an `html` or `mermaid`
option still carries one regardless of the iframe.

No caller in this repo posts this widget; `/example`, which ships outside this repo (ADR 5), is
its real caller.

**`cwd` is bound once, per thread.** `cwd` is the board's own project directory, and one of the
two places a reference may resolve — the other being the configured reference roots below. It is
the only one of the two a *caller* chooses, and confinement is vacuous if a later post can move
it, so it is accepted only on the post that creates the thread, and validated there (a **400**):

```
relative                             refused: it would resolve against the daemon's own cwd
not an existing directory            refused
the filesystem root                  refused
$HOME, or any directory above it     refused: every project at once, plus keys and history
```

The value stored is the **realpath**. A post carrying `boardId` may repeat the board's own `cwd`
but may not change it; a post naming an existing `thread` inherits that thread's directory, looked
up **server-side** from the oldest board in the thread and passed to `createBoard` as `threadCwd`,
and may not change it either — a different `cwd` there is a **400** (`cannot retarget thread: ...`)
and creates nothing. A board with no `cwd` resolves no references at all; it never falls back to
the daemon's own working directory.

**Reference confinement and caps** (ADR 3). A `Ref.path` names a file *inside the board's `cwd`,
or inside one of the configured reference roots*, and nothing else. The **spelling** does not
enter into it — one realpath check decides every reference, absolute or relative. Every violation
refuses the post that carried it (ADR 112) and never reads:

```
absolute path                        resolves wherever its relative spelling would: accepted
                                      inside the cwd or a root, refused like anything else
                                      outside both. A board with no cwd resolves an absolute
                                      path against the roots alone
realpath outside cwd and every root  refused (covers ../ traversal AND symlinks out)
the project directory itself         refused: a directory is never a reference target
not a regular file                   refused (a fifo blocks the daemon's only thread
                                      forever; a character device exhausts its heap)
larger than 512 KiB                  refused, before any of it is read (an html
                                      block's file: larger than 25,000,000 bytes)
line range past end of file          refused at BOTH ends (a trailing newline does not
                                      make a phantom last line)
```

The last three are decided on the **open file descriptor**, not on the path a second time: a
reference is opened exactly once, refusing to follow a symlink in any component while it does.
Which refusal comes back is decided only on names inside the boundary — a reference that does not
resolve inside it reports the same thing whether its target is absent, unreadable or simply
elsewhere, so a refusal is never an existence probe for the rest of the disk.

A confinement refusal **states the boundary and the ways across it**, because the post it refuses
is the only feedback the caller gets: the board's project directory, the reference roots in force
(none, when `CLAUDE_BOARD_REF_ROOTS` is absent), that a file in the project directory is named by
a path relative to it, that another directory is reached by adding it to `CLAUDE_BOARD_REF_ROOTS`
and running the installer again, and that the content goes up by value until then. Every one of
those is something the caller already supplied or configured; nothing in the message describes the
reference beyond repeating it, which is what keeps the rule above intact.

The reference roots are `CLAUDE_BOARD_REF_ROOTS` (colon-separated absolute paths), so a session can
render the skill, command or agent file it is discussing, and reference a page it has just rendered
to disk rather than inlining it. The default `install.sh` writes into the launchd plist is exactly
four directories: `~/.claude/skills`, `~/.claude/commands`, `~/.claude/agents` and
`~/Documents/renders`. An *absent* variable means no allowlist at all — the `cwd`-only boundary —
so that a default living in code cannot widen the boundary on a machine that never reinstalled; an
explicitly empty value means the same. Each root is validated exactly as `cwd` is above, with
`$HOME` decided on `dev`+`inode` rather than on spelling since macOS gives it several equally
canonical paths. A root failing any of that is dropped rather than widened or fatal, and a spec
that cannot be parsed as written (an entry that is not an absolute path, which is what a directory
name containing `:` degenerates into) grants nothing at all.

A markdown `section` is located with the same fence-aware scan `src/markdown.mjs` uses, so the
slug the agent is shown for a heading is the slug that resolves.

The same caps apply by value, 512 KiB to `text` and 25,000,000 bytes to `html` (ADR 121), and each
is a **400 on the post** either way now: by-value or by reference, the content came from the
caller, so there is a caller to tell. A `source` ref never raises a kind's cap — the whole file's
size is checked from `fstat` before any of it is read. The `html` blocks in one post also share
25,000,000 bytes between them, so a post naming several large stage files is refused at the one
that passes it, as a post carrying them by value is by the body limit.

### Answers, comments, anchors

**Commentable.** Only the rendered kinds are — `mermaid` and `html` — and they are wherever they
appear, including inside a question's `context` and inside a `compare` side. `markdown` and `code`
are not, anywhere. The rule is drawn on kind, never on position (ADR 28, which supersedes the
comment half of entry 26 and narrows entry 28).

```js
Answer  = { id, status, choice, note, images? }
          // status: 'answered' | 'unanswered' | 'deferred'
          // choice: string (single, text) | string[] (multi) | string[] ordered (rank) | null
          // note is always present, '' when empty. unanswered is explicit, never a default --
          // with one widget-level exception: a rank always shows an order, so an untouched
          // rank list sends that order as `answered`, and only Defer leaves it open.

Comment = { n, blockId, anchor, text, images?, createdAt, round, mintBlockKind, drawn? }
          // drawn: { sha, name }, only on a part the mock's own script draws (below)
          // mintBlockKind is the target block's kind at mint time, so an amend that
          // replaces a block with a different kind cannot silently re-point the anchor
          // images (on either): the stored names of its pasted images, in
          // pages/<boardId>/ (see "Paths"); absent when it has none. A comment may be
          // an image with no text, its text then ''

Anchor  = { kind: 'block' }                       // whole block
        | { kind: 'dom',     ref, hint, time? }   // "N.N.N" child-index path + a composed hint;
                                                  // time: a video comment's whole second
        | { kind: 'mermaid', ref, domRef, hint }  // node id, plus the same path + hint; ref is
                                                  // the fallback, never the model. domRef/hint
                                                  // are absent on older stored anchors
```

A comment on a node of a diagram drawn **inside a mock** is a `dom` anchor on the diagram's own
element, never a path into the drawing, which the stored html does not hold; its `hint` names the
node. A `mermaid` anchor is a node of a `mermaid` block.

`src/board.mjs`'s `ANCHOR_KINDS` no longer admits `md` (ADR 28). An `md` anchor stored by an older
client degrades to a whole-block comment, the same fallback an unrecognised kind always got.

An anchor of any kind that no longer resolves at render time is reported, not dropped: the comment
survives with `resolved: false` and a `lost` field naming what it lost (`src/board.mjs`'s
`lostLabel`) — the stored `hint` when there is one, the bare `ref` otherwise. This `resolved`/`lost`
pair is `resolveComment`'s own shape, read by the rendered page and the SSE-pushed client board
(ADR 28's element anchoring). The **Packet** below is the one consumer that drops `resolved` (ADR
99) and keeps `lost` alone.

A `dom` ref's index chain is 1-based over `Element.children` **as the browser parses the markup** —
implied `tbody`, auto-closed `p`/`li`/`tr`/`td`/`option`, and `script`/`style` counted as elements.
`src/ui.mjs` mints it against the live DOM and `src/anchor.mjs` resolves it against the snapshot;
the two trees have to agree node for node or a live element reports lost.

A `dom` anchor's root depends on which block it names: for an `html` block, that stage's sandboxed
iframe body (`resolveDomAnchor`); for a `mermaid` block's own chrome — anything but a diagram node
itself, which mints a `mermaid`-kind anchor instead — the block's own `<section data-block-id>`,
re-rendered from its stored content and resolved by `resolveDomAnchorInSection`. `src/ui.mjs`'s
`ANCHORABLE_BLOCK_KINDS` names only `html` and `mermaid`, so a click on a paragraph or a code line
never reaches the gesture at all, and a stage or diagram nested in a question's `context` or a
`compare` side is exactly as anchorable as one at the top level.

**A `question` or `compare` section is never a `dom` anchor root.** Those two kinds render no
content of their own — a card around a widget, a grid around two nested blocks — and carry no
comment area, no pin layer and no gesture; `src/ui.mjs` refuses the root by `data-block-kind`
before minting. What is nested inside them is unaffected, and is a root in its own right when its
own kind is `html` or `mermaid`.

`hint` is composed, not a bare snippet. `composeHint` (`src/anchor.mjs`, mirrored client-side in
`src/ui.mjs`) starts from the clicked element's own text, falling back to a role word (`button`,
`link`, `field`, `image`, `menu`) for role-bearing tags with none, or the tag name for anything
else empty. Only inside one side of a `compare` does it go further: the role word is appended after
real text too (`"Send button"`), and the identity is suffixed with `" in <context>"`, naming that
side's label plus the block kind it holds (`"Before html stage"`, `"After diagram"`).

**A part of an `html` stage is named with its section** (ADR 186). To the composed hint `partNames` adds
`" in <section>"`, the words of the last `h1` to `h3` that opens before the part, a video's
`" at m:ss"` staying last: `"Send invites in Next step"`, `"Criterion 2 clip in Evidence at 0:07"`.
A part that is a heading or holds one takes the first it holds. A node of a diagram in a mock is
`"<name>: <node>"` before its section, and the whole diagram `"<name>:"`, `<name>` being its figure's
(`figureName`), else `Graph`; where the diagram's element is no `<pre>`, its own words and `" in "`
open the hint. With no heading before it a part is the composed hint alone. A heading the mock's own
script made names nothing: a part under one is in the stored section around it where that heading's rank
is lower (an `h3` under a stored `h2`), and in none where it is the same or higher. The composed hint stands first because resolution matches it against
the element's own text, so a hint stored before sections resolves as it did.

What the box, the list, a number and the packet show is a shorter name, never stored for a part the
stored html holds (`partNames`, its words by `partWords`): words of separate elements stand apart
(`"Eva Marie Sandersson Huvudkontakten"`, where the hint holds `"SanderssonHuvudkontakten"`), a sign
with no letter or number at the edge of an element's words is left out unless there is nothing else
(`"Send invites →"` reads `"Send invites"`), a part with no words, or a sign alone, takes its label, or
that of the button or link it is drawn in (`saidWords`: `"Close in Next step"` for a cross labelled Close),
and a text or section over 48 characters ends at a word
with an ellipsis.

**A part the mock's own script draws** is not in the stored html, or stands at another path there. The
page sends `drawn: { sha, name }` with each comment on a part of a mock: the `sha` of the mock it was
picked in, and the name it was shown under. `applySubmit` keeps it on the comment only where the stored
html does not give that part that name, the `sha` is the block's now, and the html runs a script
(`runsScript`: a `<script>` or an `on…` handler); `name` is a string, cut at 1,024 characters. Such a
comment is found, under `name`, while the block's `sha` is still that one. Once the mock has changed, the
stored html alone decides, so it is lost. In a mock with no script a part its html does not hold is
always lost.

What this does not promise: that such a part is there. The board cannot run the script, so it takes the
page's word, and a submit body can put a comment under any name on a mock that runs a script. It stays a
comment on that mock, and nowhere else. A daemon from before `drawn` ignores the field and says lost.

**A comment on a `<video>` records its second.** The stage sends the video's `currentTime` with
the click, and the anchor stores it as `time`: whole seconds, floored, kept only as a finite number
from 0 to 86400 and dropped otherwise, never coerced from a string (`videoSecond`). The hint names
the second too, `" at m:ss"` (`" at h:mm:ss"` from an hour) after the composed hint, so the label
reads `"Criterion 2 clip at 0:07"` beside `time: 7`. A video's identity is its `aria-label`, else
its `title`, else `video`, never its fallback text (`videoIdentity`); an attribute name spelled
inside another attribute's quoted value is not that attribute. Resolution strips the suffix only
when it equals the stored `time`'s, and a timed anchor resolves only onto a `<video>`. An untimed
anchor on a `<video>` also resolves under the video's fallback text, the name a comment stored
before videos carried a second gave it. Another second on the same video is a different anchor, so
a sent comment at 0:07 leaves the video open to a comment at 0:12; the stage marks the video sent
only while it shows 0:07 (`sentTimes`). While comment mode is on the stage takes `controls` off
every video in its light DOM, the tree its own markup builds, that has them or gains them (a stage's
own script adding a `<video controls>` there or putting `controls` back), and gives them back to
those videos when it ends: a press on Chrome's native controls seeks without reaching the stage's
document, so nothing there could cancel it. The press then lands on the video itself and sends the
second it shows. A video inside a shadow root keeps its controls: a script built it, which the
markup rule above already rules out.

### A complete board

Two rounds. Round 1 carried a `markdown` reference and a `question` whose `context` holds a
referenced `html` stage; it was sent, with the question answered `deferred` *and* carrying a
`choice`, plus one comment anchored to an element inside the stage. Round 2 is open and carries a
`compare` of two by-value diagrams. Emitted by `createBoard`/`applySubmit`/`addRound`, unedited
except for `cwd`.

```json
{
  "id": "b_1d20d4f6aba431c531fa220425617217",
  "thread": "th_89521123",
  "title": "fix/session-timeout",
  "cwd": "/Users/you/projects/api",
  "createdAt": "2026-08-06T20:16:35.032Z",
  "updatedAt": "2026-08-06T20:16:35.034Z",
  "state": "open",
  "rounds": [
    { "n": 1, "postedAt": "2026-08-06T20:16:35.032Z", "status": "sent",
      "sentAt": "2026-08-06T20:16:35.034Z", "title": "fix/session-timeout",
      "action": "submitted", "awaited": true, "awaitDeadline": "2026-08-06T20:56:35.032Z" },
    { "n": 2, "postedAt": "2026-08-06T20:16:35.034Z", "status": "open",
      "sentAt": null, "title": "fix/session-timeout", "awaited": false, "awaitDeadline": null }
  ],
  "blocks": [
    {
      "round": 1,
      "id": "d1",
      "kind": "markdown",
      "source": { "path": "docs/auth.md", "section": "open-questions" },
      "text": "## Open questions\n\nShould the session survive a daemon restart?\n",
      "sha": "328b01d3c82bbaeedda1616fbdb1f6818eb546e425891d6515eb122690e8bde7",
      "html": "<h2 id=\"open-questions\">Open questions</h2><p>Should the session survive a daemon restart?</p>",
      "anchors": [ { "kind": "md", "ref": "open-questions", "label": "Open questions" } ]
    },
    {
      "round": 1,
      "id": "q1",
      "kind": "question",
      "prompt": "How long should an idle session live?",
      "context": [
        {
          "round": 1,
          "id": "h1",
          "kind": "html",
          "source": { "path": "renders/timeout.html" },
          "html": "<p>Session expired.</p>\n<button>Retry</button>\n",
          "sha": "50a43eee3656a72c172495a4b3c4e5e0b67e2434cf5a82da3d38f282b321459d"
        }
      ],
      "widget": "single",
      "options": [
        { "label": "30 minutes", "description": "Matches the old behaviour.", "preview": null },
        { "label": "24 hours", "description": "Survives a lunch break.", "preview": null }
      ]
    },
    {
      "round": 2,
      "id": "x1",
      "kind": "compare",
      "left": {
        "label": "Before",
        "block": {
          "round": 2, "id": "m1", "kind": "mermaid", "source": null,
          "text": "graph LR; A[idle] --> B[logout]",
          "sha": "a787bfa1e03cf424430625acf41c3bb9329474e070e78687ab334ed3c80696cf"
        }
      },
      "right": {
        "label": "After",
        "block": {
          "round": 2, "id": "m2", "kind": "mermaid", "source": null,
          "text": "graph LR; A[idle] --> B[warn] --> C[logout]",
          "sha": "e5e5150b8dd1a68a878ed7dc22fc8d74cb2e87bcdf87185fe67361a80ee0db58"
        }
      }
    }
  ],
  "answers": {
    "q1": {
      "id": "q1",
      "status": "deferred",
      "choice": "24 hours",
      "note": "Leaning this way; check with ops first."
    }
  },
  "comments": [
    {
      "n": 1,
      "blockId": "h1",
      "anchor": { "kind": "dom", "ref": "2", "hint": "Retry button" },
      "text": "This should say \"Sign in again\".",
      "createdAt": "2026-08-06T20:16:35.034Z",
      "round": 1,
      "mintBlockKind": "html"
    }
  ]
}
```

## Packet — what the `ask` tool returns

```js
{
  board, thread, title, round,
  status,                           // 'posted' | 'submitted' | 'discuss' | 'timeout' | 'abandoned' | 'error'
  answers:  [ { id, round, prompt, widget, status, choice, note, images? } ],
  comments: [ { n, blockId, blockKind, anchor, part?, text, images?, shot?, round, createdAt, lost? } ],
  url,
  relayed?,                         // { words, at }: answered by a relay, not a Send
  watch?,                           // a `timeout` from a Claude Code shim: the answer watch
}
```

`part` is present only on a comment on a part of an `html` stage that is found, where its `hint` names
its section or the page draws it shorter than its `hint`: the name the page draws, worked out from the
stored stage (`partShown`), or for a part the mock's own script draws the one stored in `drawn`, which
the packet itself leaves out. `anchor` stays as it was stored. A part that is a heading or holds one is that
heading alone (`"Next step"`); one with no words says what it is (`"image in Next step"`, or `row`, `cell`,
`list`, else `area`); any other is its own words and its section, and a node
`"<name>: <node> in <section>"`. In a `compare` the side is in `anchor.hint` alone. The text
channel prints `part` in the hint's place, `dom:<ref> ("<part>")`. `read` carries it the same way.

`shot` is present only on a comment on a `strip` block's shot: `{ strip, n, title, side }`, the
strip's id, the shot's 1-based place, its title and `'after'` or `'before'`, the side the
comment's html block shows. The text channel names it as `on shot <n> "<title>" (<side>) of strip
<id>` after the block. `read` carries it the same way.

`images` is present only on an answer or comment the reviewer pasted images into: the absolute
path of each file, which the agent opens to see it. The text channel names them too, as
`[images: <path>, ...]` at the end of that answer's or comment's line. `read` gives the same
paths. A text-only answer or comment carries no `images` key.

`relayed` is present only on a round the Master Chief answered on the PM's typed words
(`POST /api/board/:id/relay` below); the text channel says so in a `Relayed:` line carrying the
words.

`watch` is present only on a `timeout` packet a Claude Code shim returns, on either cap (its own
or the daemon's), and the text channel names it too: the command that keeps an answer watch on
that round, `node <clone>/bin/watch.mjs --board <id> --round <n>` (with `CLAUDE_BOARD_PORT=<port>`
in front off the default port), run as one background call. See "The answer watch" under "MCP
surface" (ADR 146). A shim under Codex or OpenCode (`CLAUDE_BOARD_CLIENT` naming either) sends none:
the wake rests on Claude Code re-invoking a session when its background call ends.

No `resolved` (ADR 99): it read as review state to every packet consumer, and duplicated `lost` —
false exactly when `lost` is present. A comment whose anchor is gone still carries `lost`, naming
what it lost, exactly as above; a consumer that used to branch on `resolved === false` branches on
`lost`'s presence instead.

`posted` means the round was not *awaited* (`round.awaited`, CONTEXT.md "Awaited"): it carried
no question block anywhere in it — top-level, or nested in a question's `context` or a `compare`
side — and it was not a page board (one `html` block, nothing else) posted with `wait: true`
(ADR.md entry 45) — so there was nothing to submit and the shim returned the instant the post
succeeded rather than waiting at all. A `posted` packet carries `answers` and `comments` only on
the drain path `noWait` opens (`POST /api/board` below): what the thread is owed and no packet has
carried rides that one response, each entry naming its own round. Without the field, and on a
daemon older than it, both arrays are empty. `discuss` means the reviewer chose Discuss in chat:
partial answers are included, the agent talks it through in chat, and what is still open then goes up
as the next round. `timeout` is the wall-clock cap (default 50m, ADR 157; restarted by the reviewer's activity on a moving round, ADR 145) and carries an explicit no-response about ITS OWN
round — an empty `answers` and no comments of its own — plus whatever the two exceptions below
owe the thread, which are owed to a timed-out round exactly as they are to any other. `abandoned`
is the round being closed under a blocked call — the
conversation that owned the board declared itself over (`fresh`, ADR.md entry 69) or the board was
abandoned directly — and it is terminal for the caller in a way `timeout` is not: the round never
reopens for the conversation that left it (on a mission's board a hand-over may reopen it under
the mission's next session, ADR 151), so
the caller posts to the current board rather than to this one. It carries whatever the store held
plus the same owed comments and answers, and the shim names it as its own outcome, never as a
submit.

**Scope: one packet is one round, with two exceptions.** `answers` holds exactly the question
blocks whose `round` is the packet's `round`, and `comments` exactly the comments left in it.
Round 6 does not redeliver rounds 1-5: the agent would re-address settled feedback and re-report
an old `unanswered`/`deferred` as a fresh signal, louder each round. Every entry carries its own
`round` (and each comment its `createdAt`), so a caller that wants the thread's history reads
`board.answers` / `board.comments`. The stored board keeps everything; the packet is the round.

Both exceptions are the same rule — **what no packet has carried is owed to the next packet the
same thread returns, once** — and both are additive: they append to the array the packet already
built, are told apart by the `round` every entry carries, and change nothing about the packet's
shape, so a consumer that has never heard of either keeps working unread. "Once" means committed
as delivered only after the response has actually left the daemon, so a dropped connection
re-delivers rather than loses, and what has been delivered is never sent again. From the read
to that commit the response holds the rounds it carries: any other response on the board in that
window, a packet or a collect, leaves them to it, and they are owed again only if it closes
unsent. They ride whatever
packet comes next, `timeout` and `abandoned` included. `GET /api/board/:id/read` is not a packet
and marks nothing (ADR 115), so what it returned is still owed: the same entry can ride a later
packet too, and the `round` every entry carries is what tells a caller it is looking at an answer
it already has. `POST /api/board/:id/collect` (ADR 146) is the other way out, and it does spend:
a round the answer watch collected is marked as a packet leaving would mark it, so no later packet
carries it.

**The first exception: a comment left on a round that is not *awaited*** (ADR.md entry 35, narrowed by
entry 45). A page board posted without `wait: true` is a round nothing ever waits on, so nothing
would otherwise carry its comments back — the reviewer's feedback on the artifact would sit in the
store unread. Such a comment rides the next packet the same thread returns, once, appended to that
packet's own `comments`; it carries its own `round`, which is how a caller tells it from the round
in hand. Collecting comments from a page board therefore costs either `wait: true` on
it, so it gets its own `/wait` call and its own `submitted` packet with `comments` populated
directly (an empty array there is a normal outcome, not this exception), or a later round that
asks something — an agent that wants them one way or the other rather than polling for it.

**The second exception: the answers of a submitted round no packet ever carried** (ADR.md entry
107). A round whose wait died and which the reviewer then submitted anyway is the shape this
exists for: a lapsed round stays `open` (ADR.md entry 50), so the submit lands and is persisted,
but that round can never hand a caller a packet again and the rule above stops any later one
carrying it. The agent is left holding a `timeout` packet claiming an explicit no-response the
store has since falsified. A round whose own response died on the wire loses its answers the same
way. So a `sent` round whose answers no packet has carried has them appended to the next packet
the same thread returns, each entry naming its own `round` exactly as it always did. A round
answered through its own `/wait` is never redelivered this way — that packet leaving is precisely
what marks it — and no packet ever carries the same answer entry twice.

**`status` is the only thing that says whether a question was decided; `choice` is not.** A caller
must branch on `status` and never on `choice` being non-null, because the three statuses do not
agree about `choice`:

- `answered` — `choice` holds the answer.
- `deferred` — `choice` may ALSO hold a selection. The reviewer can pick an option and still mark
  it "revisit later", and that tentative lean is worth carrying rather than discarding. A caller
  that reads `choice` alone therefore records a decision the reviewer explicitly declined to make.
- `unanswered` — `choice` is `null`.

`answers` covers **every** question block of that round, including ones nested in another
question's `context` or in a compare side — the renderer makes those live widgets and the page
submits them, so dropping them would lose an answer the reviewer actually gave. An answer whose id
is not a question block of the round being submitted is ignored server-side rather than stored.

## HTTP surface

```
GET  /                             Flow, the board's home page: what waits on the PM, then a line
GET  /flow                          for each other open mission with its steps or marks and the
                                    waits between missions. `/?q=` is a 302 to `/boards?q=`, where that search
                                    lives
GET  /boards?q=                     the Boards view, in four groups: what waits on the PM, the
                                    other open missions, the finished ones (each `/flow`
                                    leaves out, save one an agent still waits on an answer
                                    of, which waits on the PM) newest first with the day they
                                    finished, and
                                    every board no mission links. A mission is one line
                                    however many boards it links, with its go page and its
                                    latest landing. `q` keeps the lines `/api/search` finds a
                                    board of, or whose mission title or key, folder or session
                                    id holds it, and each shows what matched: a go page or a
                                    landing first, then another round's title, then what is
                                    written on a board, under the lines a name matched
GET  /track/:key                    opens a mission: a 302 to the owed round that has waited
                                    longest on the PM, over every board it links, while the
                                    mission reads needs-you by a round, else to its front page
GET  /track/:key/front              the front page: what the mission is, waits on and does
                                    next, its steps (each `#step-<id>`) or its phase, the
                                    first graph of its go page, its latest landing, open
                                    question and pull requests, and what its session takes.
                                    404 with no such mission; one with no board has a page
GET  /track/:key/front?parts        -> { parts: [{ name, print, html }], session, outline }: what
                                    an open front page redraws from on `missions`, `outline`
                                    its outline's markup
GET  /b/:boardId                    the served page
GET  /b/:boardId?stages=held        the same page with every stage frame empty and
                                    held (ADR 122): a tab's own catch-up read, see
                                    "SSE events"
GET  /b/:boardId?stages=<sha>,...   the frames of the stages named alone, no page
                                    around them: a tab's fill of its held frames
GET  /b/:boardId?outline            the page's outline alone: every round of every board
                                    its mission links, or of the board itself, and the
                                    mission's state off the session watcher's snapshot; then,
                                    where those rounds are two or more, the list of them as
                                    its sibling: `nav.outline-nav`, `div.rounds-list`, in
                                    that order, so a page script from before the list takes
                                    the `nav` and leaves the rest. The page puts each in
                                    place of its own; with no list in the answer it takes
                                    its list off, and the button that opens it. An empty
                                    body when the page draws neither. A tab's re-read on `missions` and on
                                    its board's own pushes. Reads
                                    board summaries, never a whole board: a summary keeps
                                    each answer's status, choice and note. `?track`, the
                                    read of a page script from before it, answers nothing
GET  /b/<asset>                     the shared script or stylesheet a page names, by
                                    content-addressed filename (ADR.md entry 70); the
                                    daemon's shared-asset route. Disjoint from the line
                                    above: an asset name contains a dot, which a board id
                                    cannot. `mermaid-<hash>.js` alone is open (the caller
                                    is a sandboxed stage, which holds no credential);
                                    `ui-`/`styles-` are gated like every other read
GET  /b/:boardId/<name>             one of the board's pasted images or thumbs (see "Paths"), gated.
                                    A sent round's page draws each as
                                    `<img src="<boardId>/<name>">`, relative to the page, so
                                    the same src is this route served and the stored file
                                    beside `pages/<boardId>.html` opened from Finder
GET  /api/health                    { ok: true, version, daemon, pid }  (open: install.sh polls it)
                                    Answers while a daemon just started still reads its
                                    boards, which a read drawn from every one of them
                                    (Flow, Boards, waiting, search, missions, a mission's
                                    front page) waits for
GET  /api/probe/documents           { ok: true } or { ok: false, code } -- whether macOS lets
                                    the daemon open a file under ~/Documents (install.sh asks
                                    it after the health gate). A code, never a name
GET  /auth/:token                   consume a handoff -> 302 + Set-Cookie  (open by necessity).
                                    Away: a page with one button, nothing spent
POST /auth/:token                   away only, the button: consume the link -> 303 + Set-Cookie.
                                    No credential; `Origin` must be the away name's own
POST /api/handoff                   { boardId?, away? } -> { token, expiresAt, ttlMs, origin }.
                                    Secret only
GET  /signin/:token                 consume a sign-in link, start the sign-in browser -> a plain
                                    page, no cookie  (open: it grants nothing)
POST /api/signin-link               { app, recipe } -> { url }  (secret only)
POST /api/board                     post a board or a round into a live thread
                                    -> { boardId, thread, round, url, clients, suppressed,
                                    awaited, awaitDeadline }, plus { answers, comments } on a
                                    post that carried noWait (see the section below)
GET  /api/board/:id/wait?round=N    blocks until the round is sent -> Packet. Secret only:
                                    never cookie-reachable -- `handleWait` also writes
GET  /api/board/:id/read            one board's rounds, answers and comments, in packet
                                    shape (ADR 115) -> { board, thread, title, url, rounds,
                                    answers, comments }. A pure read: nothing is marked
                                    delivered and nothing is written, so the same call twice
                                    answers the same twice. Secret only, like /wait: a tool
                                    calls it, never a page
POST /api/board/:id/collect         { round, session?, startedAt? } -> the round's packet plus `delivered`, once it
                                    is sent, spending it; `status: 'open'` or `'abandoned'`
                                    before then (ADR 146). The answer watch's poll. Secret only
GET  /api/board/:id/events          SSE: round pushes, state changes; `?stages=held`
                                    declares the page fills held stage frames. A page
                                    opens it only where the browser has no SharedWorker
GET  /api/stream                    SSE: one browser's shared stream (ADR 144), held by its
                                    worker for every tab; see "The shared stream"
GET  /api/stream/worker-<hash>.js   that worker's script, by content-addressed name
POST /api/stream/:id/watch          { tab, board, held? } -> { watcher, version }: a tab of
                                    that browser opened `board`; it is now a Watcher on it
POST /api/stream/:id/unwatch        { watcher } -> { ok }: that tab went away
POST /api/stream/:id/beat           { watchers } -> { unknown }: the worker still holds
                                    these tabs; `unknown` names the ones the daemon dropped
POST /api/board/:id/submit          { round, action: 'send'|'discuss', answers, comments,
                                    stages?: 'held' } -> { ok: true, board, round,
                                    submitted? }
POST /api/board/:id/abandon         {} -> { ok: true, rounds }; closes every round still
                                    open on a board a conversation walked away from
                                    (ADR.md entry 69). Secret only: never cookie-reachable
POST /api/board/:id/attended        { watcher, attended, seq?, sinceFocusMs? } -> { ok: true };
                                    the open tab reporting whether it is Attended right now
POST /api/board/:id/activity        { round } -> { round, awaitDeadline, moved }: the page
                                    reporting a pick, note or comment on the round, which
                                    restarts a moving round's wait (ADR 145); 429
                                    { retryAfterMs } inside 5 s of the last one taken
                                    (CONTEXT.md "Watcher", "Attended"); stores nothing
                                    durable itself, but a report that the reviewer has
                                    returned withdraws the stranded banner recorded on that
                                    board and opens its return gate
GET  /api/index/rows?q=             -> { html }: the Boards view's lines for the same q, and
                                    nothing else -- no page, no styles. What an open Boards
                                    view fetches on its own fifteen-second tick, and again on
                                    a `waiting` or `missions` push over the daemon-wide stream (ADR 77, amended by 87), to
                                    patch the list in place; the rows are rendered by the
                                    same function `GET /boards` uses, so the two cannot drift
GET  /api/search?q=                 archive search -> { results: [{ boardId, thread, cwd, title,
                                    kind, text, at, round?, url }] }, newest first, `kind`
                                    the thing that matched: `title` (the board's), `go`,
                                    `landing` or `round` (a round's title), `question`,
                                    `option`, `answer`, `note` or `comment`
GET  /api/waiting                   every round in the store with an OPEN WAIT (not merely
                                    unanswered, and not "stranded") ->
                                    { waiting: [{ boardId, thread, title, round, url }],
                                      total, now, missions?: { needsYou, working },
                                      onYou?, active? };
                                    newest board first, uncapped -- a client showing only
                                    its first few owns that cap. `missions` counts the
                                    missions and hand-started sessions needing the PM (ADR 131) and
                                    the missions working, for the
                                    Status item's missions row. `onYou` counts what only the
                                    PM can move and `active` the missions a live session
                                    works on, for the home views' top bar (`src/topbar.mjs`);
                                    Flow counts them off its own `GET /api/missions`.
                                    All three are absent when the missions read fails, which
                                    never fails the list
GET  /api/events                    SSE: the daemon-wide stream -- timer, settings,
                                    waiting-count and mission changes, for a process or page with no
                                    single board id to subscribe under
                                    `/api/board/:id/events` with (bin/menubar.m; the index
                                    page, src/indexpage.mjs, ADR 87). See "SSE events" below
GET  /api/pomodoro                  the whole document -> { settings, cycle, cycleDate, timer, now };
                                    rolled to the current pomodoro day first, so a read
                                    never shows an interval from a day that has ended
POST /api/pomodoro/ensure           ensure a timer exists; no-op if one already does (any
                                    phase) from the CURRENT pomodoro day; against a document
                                    left over from a previous one it rolls the day and starts
                                    a fresh work interval, in the one call
POST /api/pomodoro/pause            freeze the running interval
POST /api/pomodoro/resume           continue a paused interval from where it froze
POST /api/pomodoro/reset            end the loop: timer -> null, cycle -> 0
POST /api/pomodoro/forward          end the current interval now and begin the next phase,
                                    with the exact bookkeeping a natural boundary performs;
                                    no-op while idle; fires no notification and no cue
POST /api/pomodoro/restart          re-mint the current interval's deadline to a full phase
                                    duration (current settings); phase/cycle untouched;
                                    no-op while idle; fires no notification and no cue
POST /api/pomodoro/settings         { workMin?, breakMin?, longBreakMin?, longEvery?, notify?,
                                    bannerLevel?, menubarCountdown?, menubarHidden?,
                                    cueWork?, cueBreak?, cueLongBreak? }
                                    merged into the stored settings, not replaced;
                                    bannerLevel is one of off|no-board|this-board|always
POST /api/pomodoro/preview          { cue } -> { ok: true }; plays a cue immediately, reads
                                    and writes nothing
POST /api/pomodoro/notifyTest       no body -> { ok: true }; raises one test banner
                                    immediately, reads and writes nothing
POST /api/store/prune               { days } -> { ok: true, boards, assets, missions }, the
                                    counts removed. Deletes every board older than `days`
                                    (document and page) plus every shared asset no
                                    surviving page or asset names, and every mission
                                    retired 30 days or more ago, whatever `days` says. `days` is REQUIRED and never
                                    defaulted: a call without it is a 400. The only
                                    route that deletes a board, and nothing but a click
                                    in the index's settings panel calls it (ADR 71)
POST /api/board/:id/relay           { round, answers, words } -> { ok: true, board, round };
                                    a submit on the PM's relayed words (ADR 126). Secret only
GET  /api/missions?all=1            every mission's view, with counts -> see "The missions
                                    routes"; the cookie reads it too
GET  /api/mission/:key[?steps=1]    one mission's view, its full track with steps=1. Secret only
POST /api/mission/:key              write a mission's whitelisted fields
POST /api/mission/:key/launch       { phase, login?, prompt? }: reserve its one live session,
                                    or queue it
POST /api/mission/:key/session      { pid?, id?, name?, login? }: bind or heartbeat
POST /api/mission/:key/order        { kind: 'stop'|'comment', text? }: an order from its front
                                    page; the cookie may post it
POST /api/mission/:key/order/:id/ack
                                    {}: the order was relayed
POST /api/mission/:key/track        { steps }: set the work's track whole. Secret only
POST /api/mission/:key/step/:id     { state, reason?, open? }: move one step. Secret only
POST /api/mission/:key/step/:id/done
                                    {}: the browser's Done on a step waiting by its link;
                                    the cookie may post it
POST /api/sessions                  { intervalMs, sessions }: the session watcher's full
                                    snapshot, held in memory -> see "The session routes".
                                    Secret only
```

Posting and waiting are separate routes on purpose, so splitting `ask` into post + collect stays
cheap.

**Four gates, in order:** a `Host` that is loopback, not through a forwarder, or the one away name (403), same-origin on
every non-GET (403), a credential
on every non-GET but the away button's -- plus the four GETs held to the secret alone (401): `/wait`, because it also
writes, and `/read`, `/api/binding` and `GET /api/mission/:key`, because only a tool ever calls them -- and a credential on every other GET but
the open ones (401, secret or cookie, the tap cookie on the pages "The browser session cookie" names alone): four on a loopback name, two away. Both credential gates are written
as "everything, minus an explicit exception list", so a route added later is gated by default
rather than by whoever adds it remembering. A request target that is no URL (`//[`) is a 400 with no
body, between the second gate and the third.

### The host rule, and away

A request's origin is decided by its `Host`, on every request (ADR 158). No forwarded header grants
anything, and `Tailscale-*` headers are never read. `X-Forwarded-For`, `X-Forwarded-Host` or
`X-Forwarded-Proto`, an empty one included, refuses a request whose `Host` is a loopback name, with
away on or off: a forwarder passes on the `Host` its client sent.

| `Host` | Origin | Credentials taken | Open GETs |
|---|---|---|---|
| `127.0.0.1`, `::1`, `localhost`, `*.localhost`, any port, with none of those headers | `http://<host>` | secret, cookie | `/api/health`, `/auth/:token`, `/signin/:token`, `/b/mermaid-<hash>.js` |
| the away name, bare or with `:443`, in any letter case | `https://<name>` | cookie; the secret header is ignored | `/auth/:token`, `/b/mermaid-<hash>.js` |
| anything else | none | refused: 403, no body, logged | none |

The away name is the one line of `~/.config/claude-board/away` (beside the secret, wherever
`CLAUDE_BOARD_SECRET_FILE` puts that), read per request: a lowercase
`<machine>.<tailnet>.ts.net`. An absent file is away off. A file that is a link or not a plain file,
not this user's, open to group or others, over 256 bytes or holding anything else is off too. A
refused host is logged as `claude-board: refused host "<host>": <reason>`, once an hour per host and
reason and for 20 of them an hour, then one line saying the rest are not logged.

`url` on a post's reply, a round, a mission's `boards`, a tab's `rounds` and `/api/waiting` is the
board's page on the origin the request came in on; a mission's stored `url` is never given back as
stored. A `/signin/` url, and a loopback link an agent typed into a block, stay loopback.

```
node bin/away.mjs on <name>        publish this Mac's board at its Tailscale name, and write the file
node bin/away.mjs link [boardId]   print one https link, good once for ten minutes
node bin/away.mjs off              remove the file, then take the forwarder down
node bin/away.mjs status           the setting, and what the forwarder publishes
```

Also `npm run away --`. `on` refuses, changing nothing, when there is no secret, when what is at the
file's path is not a plain file, when Tailscale is missing, not running or has no usable name for
this Mac, when that name's first label is not `<name>`, when Funnel is on anywhere on this Mac, or
when the forwarder serves something else on 443; a forwarder that does not come up whole is taken
back down and the file removed. `link` refuses while away is off, and against a daemon too old to
answer `origin: 'away'`. `off` leaves a 443 handler that is not this board's, and names it.

The Host check does not cover a browser: a page on any origin doing
`fetch('http://127.0.0.1:7391/...')` has its `Host` set to loopback by the browser itself. So
every non-GET additionally refuses (403, no body) when `Origin` is present and is not the origin the
request came in on, or when `Sec-Fetch-Site` is present and is not `same-origin`, and every body must be
`Content-Type: application/json` (415 otherwise) and at most 25,000,000 bytes (413 naming its size
and the limit; past 100,000,000 the connection is cut with no answer). Non-browser clients (the
shim, curl, the checks) send neither header and are unaffected. Every HTML response also carries
`X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin` and a `frame-ancestors 'none'` CSP.

The two credentials and every route with rules of its own carry them in their own sections, below.

## The local secret

```
~/.config/claude-board/secret      0600, in a 0700 directory; 32 random bytes as hex
                                   generated by install.sh, NEVER rotated by a reinstall
                                   (CLAUDE_BOARD_SECRET_FILE relocates it, for the checks)
x-claude-board-secret: <secret>    request header; the file is re-read per gated request
                                   and at each heartbeat of an open event stream,
                                   which is what makes rotation revoke; compared with
                                   crypto.timingSafeEqual, length-guarded
```

**Every non-GET request** must carry it — except the cookie-writable routes, which also take the
session cookie and are listed under it below, and the away button's `POST /auth/:token`, which takes
neither. On the away name the header is ignored, so a route that takes the secret alone is refused
there whatever the request carries. `POST /api/board/:id/abandon` is deliberately **not** among them: only the
shim that owns a board may close its rounds, never a browser looking at it. A missing or wrong
credential is **401 with no body**: nothing about
what is behind it, not even whether the board exists. A daemon that finds no secret file says so
on stderr at startup and refuses everything gated: it fails closed, never open. `bin/mcp.mjs`
reads the secret at startup, sends it on every call, and refuses every tool call it has, `read`
included (naming `./install.sh`, writing nothing, and naming the tool it refused), when it has
none or the daemon answers 401. `SECURITY.md` carries
why a local secret exists at all.

## The browser session cookie

**Every route but the open ones in "The host rule, and away" requires a credential**, reads
included -- and the GETs held to the secret alone are never satisfied by a cookie. The browser cannot read a 0600 file, so it holds these instead, always set together:

```
Set-Cookie: cb_session=<HMAC-SHA256(secret, "claude-board/session/v1")>;
            Path=/; Max-Age=34560000; HttpOnly; SameSite=Strict[; Secure]
Set-Cookie: cb_tap=<HMAC-SHA256(secret, "claude-board/tap/v1")>;
            Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax[; Secure]
```

Host-only (no `Domain`), `HttpOnly`, and **not** a session cookie: a bookmarked
board opened days later has to work. Each value is the same on every origin. `cb_session` is the
sign-in, and "the cookie" everywhere in this file; `cb_tap` opens a board page, and a list or a front page
at an address the person opened, and nothing else.

**It lasts while it is used** (ADR 159): `Max-Age` is 400 days, and every request
`cb_session` authorizes answers with both `Set-Cookie` lines again, so a browser holding only the
first gets the second. These renew neither: a request on `cb_tap`, an event stream
(`/api/events`, `/api/stream`, `/api/board/:id/events`), a request from another site, a prefetch, an
open route, a request that also carries the secret, and a refusal.

**What another site can start.** A `cb_session` GET must look same-origin: no `Origin` but its own, no
`Sec-Fetch-Site` but `same-origin` or `none`; both absent passes. `SameSite=Strict` keeps it off
another site's requests before that. `cb_tap` travels on a link followed from another site, and is
accepted on `GET /b/:boardId`, never as a write credential: no `Origin`,
no `Sec-Purpose` or `Purpose` naming prefetch, and when any of `Sec-Fetch-Site`, `-Mode`, `-Dest` or
`-User` is present, `Sec-Fetch-Mode: navigate` and `Sec-Fetch-Dest: document`, whatever the site.
`/`, `/flow`, `/boards` and `/track/:key/front` accept it in that shape with `Sec-Fetch-Site: none` alone
(ADR 187), since Safari holds `cb_session` back from an address typed over another site's page and from a
restored tab; the page then takes no click until a second has passed since it was shown, came back to
the front or was last clicked, and every one after the first that lands (`src/hold-presses.mjs`). With the same header a spent `/auth/:token` leads
to `/`. Every other route refuses it, the assets and images under `/b/` and everything under `/api/` among
them. The 401 of
`/`, `/flow` or `/boards` to a request of that shape carrying a valid `cb_tap`, that accepts `text/html` and
whose `Sec-Fetch-Site` is neither `same-origin` nor `none` (absent included), is a page of its own: it
says the browser is signed in and gives the address, without its query, to type. Every other refusal
is the same with or without `cb_tap`.

`Secure` on the away name alone. It is left off on loopback, and not because it would be ignored there: Chrome treats `http://127.0.0.1` as a
potentially-trustworthy origin and *does* return `Secure` cookies to it. It is omitted because on
plain-http loopback it buys nothing, and would break any browser that does not
implement that carve-out (`src/secret.mjs` records the same correction).

**Derived from the secret, not random**, which is what makes it survive a daemon restart: any
daemon holding the same secret accepts the same cookie, so `launchctl kickstart`, a crash and a
code reload are all invisible to an open browser. Rotating the secret invalidates every browser at
once, an event stream it holds open within one heartbeat — intended.

The strength of `cb_session` over boards, precisely: "may read every board and answer any open round" — plus the
writes below. It is refused in the
`x-claude-board-secret` header, so it can never create a board and therefore never make the daemon
resolve a file. It is **not** scoped to one board. An away browser holds the two and nothing else, so
it can do exactly what a signed-in browser on this Mac can.

Every write it reaches, on both origins, as the closed sets in `src/server.mjs` name them:

| Family | Actions |
|---|---|
| `/api/board/:id/` | `submit`, `attended`, `activity` |
| `/api/mission/:key/` | `order` (a `pm` order wants the secret), `recheck` |
| `/api/mission/:key/step/:id/` | `done` |
| `/api/stream/:id/` | `watch`, `unwatch`, `beat` |
| `/api/pomodoro/` | `ensure`, `pause`, `resume`, `reset`, `settings`, `preview`, `notifyTest`, `forward`, `restart` |
| `/api/store/` | `prune` |

It is additionally accepted on `POST /api/board/:id/attended` — a browser holding the cookie is the
only party that can honestly report whether its own tab is Attended, and the report reaches less
than `submit` already does: no round named, no answer carried, nothing durable touched (see that
route's own section, below).

It is additionally accepted on `POST /api/board/:id/activity` (ADR 145): the page is the only
party that sees the reviewer pick, type or comment, and the report reaches less than `submit`
does: it moves an open round's deadline later and answers nothing.

It is additionally accepted on the three shared-stream writes, `watch`, `unwatch` and `beat`
(ADR 144): the browser's worker registering its tabs as Watchers, which reaches what holding a
board's `/events` stream and posting `attended` already reach.

It is additionally accepted on nine pomodoro writes — `ensure`, `pause`, `resume`, `reset`,
`settings`, `preview`, `notifyTest`, `forward`, `restart` — so the index page's switch and its
settings popover can drive the clock. The clock itself never gates an `ask` and never reaches a
tool. **`settings` is the one that reaches past the clock**: `bannerLevel` lives in the same
document, it is merged in and persisted like any duration, and the Stranded rule reads it back
before every announcement, so `bannerLevel: 'off'` from a cookie durably suppresses the Stranded
banner for every board on the machine, across restarts. `SECURITY.md` "What the cookie may write"
prices that. The list stays a closed, named set: a pomodoro write added later is secret-only until
someone deliberately names it — and one that reaches a board the way `settings` does needs that
priced before it is named.

## Authorizing a browser

A credential never appears in a URL a bookmark can capture. Instead:

```
POST /api/handoff       { boardId?, away? }  (secret required)  -> { token, expiresAt, ttlMs, origin }
GET  /auth/<token>      302 -> /b/<boardId> (or /), Set-Cookie: cb_session=… and cb_tap=…
                        away: 200, the sign-in page; nothing spent, no Set-Cookie
POST /auth/<token>      away only: 303 -> /b/<boardId> (or /), the same two, Secure
```

`POST /api/handoff` mints a **single-use, ~30s** token (`CLAUDE_BOARD_HANDOFF_TTL_MS` overrides,
for the checks). With `away: true` the token is for the away name, lives **10 minutes** and is held
to the token of that moment, so changing the secret voids it; with away off that is a 409 whose
`error` is why. `origin` is `'loopback'` or `'away'`; a daemon from before away answers none. It takes the secret only — the session cookie is refused here, so a browser
cannot mint itself a second credential. The caller names a *board*, never a path: anything that is
not a board id redirects to the index, so there is no attacker-chosen redirect target to validate.

`GET /auth/<token>` consumes it, sets both cookies, and redirects to a **clean** URL. Expired,
already used, minted for the other origin (which spends it) and never existed are one
indistinguishable refusal; a browser already signed in is sent to the home page instead. Away the
`GET` answers a page with one button and spends nothing, since a chat's preview fetches a link nobody
tapped; its button is `POST /auth/<token>`, whose `Origin` must be there and be the away name's own.
That page alone answers `Referrer-Policy: strict-origin`: under `no-referrer` a browser sends the
form's `Origin` as `null`. The token is process-local, so
it does not survive a daemon restart — the opposite of the cookie it hands out, deliberately. The
shim opens the tab on a handoff URL rather than a board URL, rebuilding that URL from its own base
URL and the returned token rather than trusting anything in the response body.

`node bin/authorize.mjs` (`npm run authorize`) is the recovery command: it mints a handoff and
opens the browser. `--print` emits the URL instead, for a second profile or a different browser;
an optional board id argument lands on that board rather than the index. `src/handoff.mjs`
`recoveryCommand()` is the single source of that string.

## Starting a sign-in

A link that starts a sign-in browser on the machine running the daemon, for a person who is not at
a terminal. It logs nobody into the board: the person still signs in, in that browser.

```
POST /api/signin-link   { app, recipe }  (secret required)  -> { url }
GET  /signin/<token>    200 page: the sign-in browser is opening. No Set-Cookie
```

`POST /api/signin-link` takes the secret only, like `/api/handoff`. `app` must match
`^[a-z][a-z0-9-]{0,63}$` and `recipe` must be an absolute path to an existing file. `url` is
`http://127.0.0.1:<port>/signin/<token>`, the daemon's own port whatever `Host` the request carried.

| Status | Body | Meaning |
|---|---|---|
| 200 | `{ url }` | minted |
| 400 | `{ error }` | a bad `app` or `recipe`, or the sign-in script is absent |
| 401 | none | no secret; the session cookie counts as none here |
| 415 | `{ error }` | the body is not `application/json` |

`GET /signin/<token>` consumes the token and starts, detached and with no shell,
`node <script> signin <app> --recipe <recipe>`, then waits up to 2 seconds before answering. Its
stdout is discarded and its stderr is the daemon's, so it lands in the daemon's log; a non-zero exit
also logs the app and the code. `<script>` is `CLAUDE_BOARD_SIGNIN_SCRIPT`, or
`~/.claude/scripts/ui-evidence/capture.mjs` without it, and the launcher does not pass that variable
through. A used or unknown token, one whose script or recipe has gone since the mint, or a run that
fails to spawn or exits non-zero inside the wait answers 410 and one page saying the link is spent
and to type the sign-in command instead. A run that fails later has already answered 200. A request
another site sent (`Sec-Fetch-Site` other than `none` or `same-origin`, or a foreign `Origin`), or a
browser's prefetch (`Sec-Purpose` or `Purpose` naming it), gets that same 410 and leaves the token
unspent. Neither page carries the token, and neither sets a cookie.

The link has no expiry: it is good until it is used or the daemon restarts, and it is never written
to disk. It is a store of its own, so `/auth/<token>` never honours one and `/signin/<token>` never
honours a handoff. SECURITY.md "The sign-in link" says why it needs no 30 seconds.

## Refusing a caller with no credential

**401, one status code everywhere.** No `WWW-Authenticate` header: it would raise a browser
password prompt in front of the page that explains the actual fix, and there is no password to
type.

A **browser navigation** (a path outside `/api/` whose `Accept` includes `text/html`) gets an HTML
page naming the recovery command verbatim, away the one that makes a fresh link; a signed-in browser
another page sent to `/`, `/flow` or `/boards` gets the one naming the address to type ("What another site can
start"). Everything else — `/api/*`, the SSE stream, curl, the
shim — gets `{ error, recover }` as JSON and no markup. Neither reveals anything about the store:
the same page is served whether or not the board exists.

## `POST /api/board`

`{ title, blocks, cwd?, thread?, wait?, noWait?, movingDeadline? }` starts a new thread;
`{ boardId, blocks, title?, wait?, noWait?, movingDeadline? }` pushes into a live one. `cwd` is only meaningful on
the thread-creating form. `title` is meaningful
on **both**: on the `boardId` form it labels the round being minted or amended. `wait` (boolean,
default `false`) is meaningful only on whichever call actually MINTS the round being posted — an
amend never mints one, so `wait` on an amending post is inert (the round it would apply to was
already stamped `awaited` when it was first minted, per the paragraph above naming
`awaited`/`awaitDeadline`). It sets `round.awaited` together with the question-block check
already run on the same blocks: see "Round `awaited` / `awaitDeadline`" above.

**`page` on a top-level block names the round** (`'go'` or `'landing'`, "Round `page`" above). It
rides on a block, by custom the first, because every shim passes a block's fields on as it got
them, so one started before the field posts a named page too. Any other value, or two different
names in one post, is a **400** and nothing is written; the same name on several blocks is one name.

**`mission` (a stored mission's key, either form) links the board to that mission** (ADR 123,
169): the daemon appends `{ id, url, at }` to the mission's `boards`, `url` the one this post's
reply carries, and stores `mission` on the board. A later round naming a mission links a board
that had none; a board never moves from one mission to another, so naming a second is a **400**,
`board <id> belongs to mission <key>, not <other>: ask with fresh for a board of its own`.
No post makes a mission (ADR 169): each of these is a **400** before anything is written, naming
the key: a key off the pattern, `mission "<key>" is not a mission key: letters, digits, - and _,
at most 80`; a key no mission is stored under, `mission "<key>" is not stored: name a mission the
mission tool lists, or none` (a record stored but unreadable counts as stored); and a post whose
`session` is bound to another mission, `mission "<key>" is not the posting session's: it is bound
to mission "<bound>". Name that one, or none`. A post naming a mission whose `session`'s binding
cannot be read is a **503** before anything is written, `mission "<key>" could not be checked against the
posting session's: its binding did not read. Try again, or name none`. A post naming the mission its own session is bound
to is that session's post, as one naming none (ADR 150 below). **A post naming no mission links to the one
its session is bound to** (ADR 141, "The missions routes"): the post's `session` (below), or the
id the session watcher lists for that process, matched against each mission's bound session; a
board that already belongs to a mission stays with it. A later round naming no mission on a board
whose session has moved on, now bound to another mission or the session the board's mission
records as `ended` (it left, was taken over, or a launch replaced it), is a **400** before anything
is written, `board <id> belongs to mission <key>, and the posting session is bound to mission
<other>` (or `has left it`) `: ask with fresh for a board of its own`: its round would put the
old mission at needs you. The shim sends `mission` only when the `ask` call names one.

**`session: { pid, procStart }` (either form) names the agent session posting** (ADR 131): the
process id of the agent session the shim runs under, and that process's start, UTC ISO-8601 to the
second (`2026-10-29T12:10:15Z`, milliseconds allowed). Any other shape (a pid that is not a
positive integer, a start with an offset or no zone, another field) is a **400** before anything is
written. The daemon keeps `session: { pid, procStart, id }` on the board, `id` the session id of
the one listed session ("The session routes") with that pid and start, else `null`; the post never
names an id itself. The first post to name a session decides the board's: a later post from the
same pid and start fills an `id` still `null` or takes its new one (the session resumed in its own
process), a post resolved to the same `id` from a new process takes its pid and start, and any other
post moves nothing (and still lands). Starts match to the second. An open round on the
board then puts that session at needs you. The shim sends its parent process (the
`claude` process that spawned it) and that process's start as `TZ=UTC ps -o lstart=` prints it,
read once at startup; a start it cannot read sends no `session`, never a failed post.

**`movingDeadline: true` is the caller stating its wait follows the round's stored deadline**
(ADR 145), which lets the reviewer's activity move it. It is stamped on the round the post mints,
when that round is awaited, and nowhere else; an amend never stamps it, since an amend keeps the
round as it was minted. An amend of a round carrying it, or a retry answered from what its
`requestId` did (below), restarts that round's wait: either is the caller asking again, and it waits
to the deadline the response answers, so a re-ask late in the wait would otherwise end minutes after
it. Anything but `true` is no declaration: a shim from before the field sends nothing, gives up
at its own fixed cap, and its round's deadline stays where it was minted, so moving it would only
promise the reviewer a wait nobody is doing.

**`noWait` (boolean) is the caller stating it will not open `/wait` on this post**, which is what
makes the response the thread's next packet. On it the daemon drains into that response whatever
the thread is owed and no packet has carried (an answer sent after an earlier round's wait ended,
every undelivered comment, the amended round's own included), so the body carries `answers` and
`comments` beside its usual fields, once. The FIELD decides and the daemon's own `awaited` verdict
does not: the two sides can disagree about whether a post is awaited, and a shim from before the
field never sends it, so an old shim can never mark delivered what it did not return. A post the
shim then waits on carries no `noWait` at all and is never drained twice.

Pushing into a live board **amends** the latest round in place — a block whose incoming id
already exists on the board replaces it, everything else is appended to that same round — while
that round is still `open`, **carries a question block somewhere in it**, and **its own wait has
not lapsed**. Otherwise it mints a new round. A wait-lapsed round stays `status: 'open'` forever
(only a submit or an abandon moves `status`), so `open` alone would send every later question in
the conversation into a round nothing is listening to.

**A reference that does not resolve refuses the whole post** (ADR 112): a **400** carrying one
message per failed reference — every one of them, wherever it sits (top level, a question's
`context`, a `compare` side, a variant option) — in the shape "Reference confinement and caps"
above describes, and nothing is stored, rendered, broadcast or pushed. The refusal is decided
during normalisation, before the board document is written or amended, so a refused post leaves
the store exactly as it was: the same post with the reference fixed lands normally, and a round
already open on another board stays open. This is what replaced landing the round with a
"could not resolve" note on the reviewer's page while the caller got a 200 and never learnt.

**A diagram that does not parse refuses the whole post** (ADR 117): the daemon checks every
by-value or referenced `mermaid` block, and every `mermaid` fence in a by-value or referenced
`markdown` block, wherever it sits in the block tree. Its **400** carries one message per
failing diagram, joined with any reference-refusal messages: the block id, the question and
context position, or the fence's ordinal and its referenced file; the page engine's first error
line and line number; and the ways out, fix the source and post again, or post an unfixable
fence by value with its language changed so it renders as code. The same page engine runs in a
sealed VM context; a diagram over the page's own 50,000-character limit is refused before it
parses, while a non-parse engine failure is logged and fails open. Nothing is stored, rendered,
broadcast or pushed, and the same rule applies on an amend, leaving its stored round unchanged.

Either way the response is `{ boardId, thread, round, url, clients, suppressed, awaited,
awaitDeadline }`, plus `answers` and `comments` on a post that carried `noWait: true` (below) and
on no other, `round` naming whichever round was amended or minted, `awaited` carrying that round's
own minted `awaited` flag and `awaitDeadline` its stored deadline (null when nothing awaits it), the
instant a caller following the stored deadline waits to: on an amend of a `movingDeadline` round,
the one the amend restarted. The flag is on the response because the daemon is the only side that has seen the
normalised round: the poster checks the raw blocks it sent, which is a different question (the
case that first split the two answers — a page board whose `html` `source` failed to resolve, minted
*not* awaited — is a refusal now rather than a round). A caller deciding whether to wait should
prefer this field and fall back to its own shape check only when it is absent (a daemon older than
this field).

**`suppressed`** answers whether this *board's* auto-open was Suppressed (CONTEXT.md "Suppressed";
ADR.md entry 91), in which case a caller that would otherwise open a tab must not, and the stranded
banner announces the board instead. One condition, taken at the instant the board is created:
some board on this daemon — any board, any project, focused or not — already has a Watcher. The
round-banner level (`bannerLevel`, "Pomodoro settings" above) does not enter into it:
suppression trades the tab for a banner, so the one banner a Suppressed board's first round is
owed fires at every On level, whatever that level's own attendance condition says about ordinary
stranded rounds. `bannerLevel: 'off'` is the one level that silences it too (ADR 106): the
reviewer asked for silence in as many words, and the Popover's Waiting list is what remains. A Watcher whose
tab has gone does not count: the test is a subscription this daemon can still write an event to,
not merely one it has not yet reaped.

Decided on the call that mints the board and never re-decided by a later one; a Watcher arriving
afterwards does not retrospectively suppress an open that already happened. It is recorded on the
board document as `suppressed` and stripped from everything a client sees, like `strandedBanner`
beside it, because the stranded rule reads it back long after the response is spent — and that rule
**spends** it the first time a Watcher reports the board focused, since a board the reviewer has
reached needs no banner telling them it exists. A push into a board reports the stored value, which
is therefore false once it has been visited; only a thread's first board consults it at all. The
one exception is a post moved onto its mission's board (`moved: true`, "One board per mission"
below): that board is the session's first, so the answer is decided again at that post, by the
same condition. A daemon older than the field omits it, and a caller then opens exactly as it
always has.

A **retry** carrying a `requestId` this board has already applied is answered from what that id
already did (`deduped: true`) while the round it guarded is still `open`, **its wait has not
lapsed**, **and the content that round resolved has not changed on disk**. The answer carries that
round's `awaited` and `awaitDeadline` and the board's `suppressed`, as the post that applied the
id did, so a caller following the stored deadline waits to it on a retry too. A round whose
`awaitDeadline` has passed can never hand a caller a packet again, so it is never the answer to a
retry: the post falls through and mints the next round, against a live deadline. A retry answered
on a `movingDeadline` round restarts its wait (above) before it answers, so the `awaitDeadline` it
carries is the restarted one; the restart writes the board and its page and publishes the
`deadline` event as an `activity` report's move does.

The content gate is what makes `requestId` an identity over what a round *resolved to* rather than
over the bytes of the request. `requestId` is derived from the raw blocks, and a raw block names a
file by **path**, so "post an artifact, regenerate the file it references, ask again" re-sends a
byte-identical body: keyed on the body alone, the reviewer keeps seeing the old snapshot while the
caller is told the new one landed. On a retry the daemon re-resolves the guarded round's
`source` blocks and compares each against the `sha` it snapshotted; any difference makes this a
different request. By-value content needs no such gate: it travels in the body, so changing it
changes `requestId`.

A **first post** (no `boardId`) repeated under a `requestId` is answered the same way, with the
board the first one made (`deduped: true`), when a stored board in the post's `cwd`, `thread` (when
it names one) and mission holds that `requestId` on its latest round, that round passes the gates
above, and the post's `session` posted it. A post naming no `session`, or carrying `fresh: true`,
is never a repeat: it makes a board of its own. A hung daemon holds a first post its caller gave up
on and runs it and the caller's repeat both once it recovers; this is what keeps those one board.

A retry refused by any of those three gates **mints the next round**. It is never amended into the
round it was refused against, even when that round is open and asks something: appending would
leave the reviewer one round holding both snapshots and both copies of the question, and the packet
reporting two answers for the one question that was asked.

The question is what makes a round amendable, because amending exists for one situation: the agent
is still assembling a round the reviewer has not answered yet. A round that asks nothing is
complete the moment it lands — nothing can ever answer it, so it stays `open` for good — and a
later post is a new round beside it, not an edit of it. An artifact posted alone and a question
posted after it are therefore two rounds, two pages one flip apart: a mock and the questions about
it go up as one round, the mock in its question's `context` or as its rendered options.

A board can consequently hold **two open rounds at once**: an artifact round nobody will ever send,
and the question round after it. Wherever this protocol says *the open round*, the round an amend
lands on, it means the **latest** open one. A submit is not bound to it: it names the round of the
page the reviewer sent from, which may be any unsent round (ADR 134).

## `POST /api/board/:id/submit`

```js
{
  round: 1,                                       // required; the round of the page the
                                                  // reviewer sent from; any unsent round
  action: 'send' | 'discuss',
  answers:  [ { id, status?, choice, note? } ],   // status defaults to 'answered' when
                                                  // choice is present, 'unanswered' otherwise;
                                                  // any question block with no entry here is
                                                  // synthesised as unanswered server-side
  comments: [ { blockId, anchor, text, drawn? } ], // n, createdAt, round assigned server-side;
                                                  // drawn: { sha, name }, on a part of a mock
                                                  // ("Answers, comments, anchors")
  // either an answer or a comment may also carry
  //   images: [ 'data:image/<png|jpeg|gif|webp>;base64,...' ]
  stages: 'held',                                 // optional: sent by the page, asking for
                                                  // `submitted` in the answer
}
```

A sent round answers **200** `{ ok: true, board, round }`, the board's id and the round sent. A
body carrying `stages: 'held'`, as the page's own Send does, also gets `submitted`: the
`submitted` push (see "SSE events") its stream carries, `{ round, board, html }`, every stage
held. The tab that sent closes its round from it whatever its stream's state, since a browser
whose stream worker ended delivers no push to any of its tabs until a beat finds the worker gone
(ADR 144). It applies the one that lands first of the two, and this one only while its own copy
still has the round unsent. A relay never carries it, its answer reaching an agent whole, and a
payload that fails to build is left out: the round is stored by then.

**Pasted images.** Each data URL's bytes must be a real image of the type it names (its leading
bytes are checked), at most 10 MB decoded, and a submit's images together at most 20 MB
(`MAX_IMAGE_BYTES`, `MAX_SEND_IMAGE_BYTES` in `src/post-limit.mjs`); anything else is a **400**
naming the fault or the limit, and nothing of the submit is kept. The page refuses past the same
limits before sending; this is the backstop. Kept images are written to `pages/<boardId>/<name>`
before the board that names them, and the stored answer or comment holds `images: [<name>]`.
This route's body cap is its own, `MAX_SUBMIT_BYTES`: a post's 25,000,000 bytes plus the 20 MB
of images as base64.

`round` names the round the page believed it was answering when the reviewer pressed the button:
the page on screen. Send's check, its count of questions left and the answers it posts cover that
page alone; another unsent page keeps what was typed on it and sends from its own page.
Omitting it is a **400**; naming a round that has already been **sent** is a **409** whose body
carries `{ error, board, round }`, `round` naming the latest round still unsent (`null` when every
round has gone out, which is also what a submit naming no round at all is answered with). Without
it, a second tab — or a plain double-click, since the send bar sits outside the round section and
so is never disabled by the history collapse — appends the same comments a second time under fresh
numbers and re-applies answers to a round that already went out. A 409 means "already sent" and is
not an error state.

`action` is the whole difference between the two ways out of a round, and the body is otherwise
identical, because `discuss` is defined as returning *whatever is filled in*, not a degraded
second path:

- `'send'` → `board.state = 'submitted'`, packet `status: 'submitted'`.
- `'discuss'` → `board.state = 'discuss'`, packet `status: 'discuss'`; partial answers are
  included, the calling agent talks it through in chat, and what is still open then goes up as
  the next round.

**Not sent, rather than still open** (ADR 114): a round nobody has answered takes a Send however
the agent's wait ended. A Lapsed round (still `status: 'open'`, ADR 50) always did; an
**abandoned** round does too, and `applySubmit` marks it `sent` from whichever state it was in. Its
answers are then owed to the thread's next packet, or collected by `read` above, which is the only
path an abandoned board has, since no wait ever returns to it. The page says as much rather than
hiding it: the round keeps its widgets and its Send bar live (`historical` in `renderRoundSection`
is `sent` alone, server-side too, so a reload takes nothing back), and the pill reads `open`
where Send works (ADR 156), with a hover text promising that comments and answers sent here are saved and reach
the next agent that reads the board. A page board's comment panel is the one exception: it renders
only while a wait is open on its round (`renderPageCommentPanel`), so an abandoned page round
shows its comments and no compose form, exactly as a lapsed one does.

The page renders both as buttons in one `.send-bar` (`#send-btn`, `#discuss-btn`), which
`body.readonly` hides wholesale — so the standalone `file:` archive offers neither.

**A Fire records itself on the mission.** When the round just sent holds a `single` question
carrying `action: 'fire'` answered with option 0's label, and its board is linked to a mission
(`board.mission`), the submit writes `fire: { at, by }` on that mission, `at` the daemon's time
and `by` `'round'`; `'card'` stands in records from when the Missions page's cards could fire,
and a page still open from then, whose body carries `via: 'card'`, is answered as any Send. It
is the board's own write, so a Fire reaches the mission whether or not the grill session that
asked is still alive to copy it, and `missions` goes out on the daemon-wide stream. Any other pick,
or a `merge` question, writes nothing, and so does a Fire whose round holds an answer with a
note or a comment, from the page or a relay alike: the grill session reads the note
(`read`, or its packet), the mission's `fire` still unset and the session still holding it, and
answers it on the board, or writes `fire` itself through the mission write. A mission record that cannot be read or written is warned
and the submit still answers 200, the round sent. A repeat on the sent round is the 409 above, so
one round writes `fire` once.

## `POST /api/board/:id/relay`

```js
{
  round: 3,                                       // required, an integer: the round answered
  answers: [ { id, status?, choice, note? } ],    // as a submit carries them; default []
  words: 'yes, merge it',                         // required: the PM's words, verbatim
}
  -> { ok: true, board, round }
```

Secret only; on no cookie list, so a browser cannot forge one, and answers through `submit`
instead (ADR 126). The Master Chief answers a session's open round on the PM's own words, typed to
it rather than on the page. It is a submit with `action: 'send'`, through the submit route's own
path, so everything above holds: the round is sent, its tabs are pushed, a waiting `ask` wakes,
`waiting` and the mission's `missions` go out on the daemon-wide stream, a Fire is recorded on the
mission with `by: 'round'`, and a question with no entry in `answers` is unanswered. The round then records `relayed: { words, at }` (`at` the
daemon's ISO time of the relay), carried by every packet and `read` of it; the shim's text channel
says so on its own line, `Relayed: the Master Chief answered this round on the PM's words at
<at>: "<words>"`.

Refusals, each writing nothing: a body that is not an object, `words` missing, empty after trimming
or over 1 KB in UTF-8, `round` not an integer, or `answers` not an array is a **400**; an unknown
board is a **404**; a sent round is a **409** as for a submit, and so is an **abandoned** one,
which a Send would still take (ADR 114): its conversation walked away, so nobody waits on the yes,
and a successor reading the board later must not find an approval meant for a session that is
gone.

`relayed` proves which path answered, not who typed the words: any process of this user holding
the secret could post a relay, as it could already post a submit.

## `POST /api/board/:id/abandon`

```js
(no body) | { session?: { pid, procStart }, round?: n }  -> { ok: true, board, closed: [1, 2…] }
  -> 400 { error }   a `round` that is not a positive integer, or one with no `session`
```

The shim declaring that the conversation which owned this board is over (ADR 69; `fresh` on `ask`,
"MCP surface" below). Every round still `open` on the board is closed — `status: 'abandoned'`,
`awaited: false`, `abandonedAt` stamped (see "Board document" above) — and `closed` names them, or
is empty when there was nothing left open. Idempotent by construction: a second call finds no open
round and closes none. A board id that names nothing is a **404**.

The board document and its `pages/<id>.html` are both rewritten, unlike the `/wait` timeout branch
which writes only the document: this is the last write the board gets unless a late Send arrives
or, on a mission's board, a hand-over reopens the round (ADR 151), and since
ADR 114 what it has to carry is the opposite of what it once did. The round keeps its widgets and
its Send bar live in the stored page, because a reviewer who reloads after the abandon can still
answer and that answer is stored (`POST /api/board/:id/submit` above); freezing the page would
freeze away the one path an abandoned board's answers have. `awaitExpired` is broadcast
once per closed round, the same nudge and the same event a wait dying of its own clock sends.

**Secret-only.** It is off `BOARD_COOKIE_ACTIONS`, so the session cookie does not reach it and a
browser cannot close a round it is looking at. The only caller is the shim that posted the board,
naming the board id it holds in its own memory — which is what scopes this to the declaring
session: nothing here reads `cwd` or `thread`, so two sessions in one project directory cannot
touch each other's boards.

Closing the rounds is also what takes the stranded Banner down: the rule is told the board was
abandoned, which cancels a grace still counting down and withdraws a banner already on screen by
SIGTERMing the process serving its click. Nothing can re-arm it, because only a round landing on
this board could, and none ever will. Abandoning is NOT returning: the announcement mark and the
return gate are left exactly as they were, so this withdraws a banner without ever buying another
one (ADR.md entry 74).

## `POST /api/board/:id/attended`

```js
{ watcher: '<id from the stream's own "watcher" event>', attended: true | false,
  seq?: 0, 1, 2…, sinceFocusMs?: 0, 1, 2… }
  -> { ok: true }
```

The open board tab reporting whether it is Attended (CONTEXT.md "Watcher", "Attended") — visible
and focused, right now. `watcher` names which SSE connection (`GET /api/board/:id/events`) this
report updates; a `watcher` the daemon has no live subscription for, or a board id with none at
all, is a silent no-op rather than a 404 or a 400, since the tab has no way to know from its own
side whether it lost that race against a disconnect.

`seq` is the page's own monotonic counter for the edge being reported, and reports that arrive out
of order are dropped rather than applied. They can arrive out of order: a focus and a blur ~100ms
apart are two POSTs, and the browser opens a second connection for the later one while the first is
still outstanding. A blur overtaken by its own earlier focus would otherwise leave the Watcher
marked attended with the reviewer gone, and no further DOM edge is coming to correct it — so the
board would raise no banner for the rest of that wait. It is optional, and a report without one is
applied and leaves the counter alone, so a page predating the ordering keeps working; present and
malformed is a 400.

`sinceFocusMs` is how long ago the TAB last had focus, and it exists so the two-minute look-away
window (ADR.md entry 73) survives an SSE reconnect. The daemon's own record of when a tab last had
focus lives per Watcher, and a reconnect mints a fresh one — so a buried tab's first report through
it would otherwise read as "never focused", the window would read as spent, and the bare grace
would be armed under a reviewer who looked at that board thirty seconds ago. It seeds the stamp
only when the daemon has no observation of its own, so a report can never extend a window already
running, and a tab that has never had focus does not send the field at all. Optional and validated
exactly as `seq` is; a value old enough to be spent lands as an expired window, not an error.

It is the page's own claim, like `attended` beside it, and the same write credential reaches both.
It is not merely a weaker `attended: true`, though: a seeded window holds a banner back WITHOUT
opening the return gate, where a report of `attended: true` opens it. So the two differ in kind
rather than in degree — one is a quieter state, the other a louder one — and a forged report can
buy silence either way. What neither can buy is a second banner for a round already announced,
which is the mark's business and not this route's.

Cookie-authenticated exactly like `submit` (see "The browser session cookie" above): a browser
holding a live stream on this board is the only party that can honestly answer this question, so an
unauthenticated report is refused rather than believed. What a forged one would buy an attacker:
`SECURITY.md` "What the cookie may write".

What it stores is a fact about a live SSE connection and nothing about the board. It is not,
however, a route with no durable consequence: the stranded rule reads that fact immediately, and a
report that the reviewer has RETURNED opens the return gate on the banner record standing on the
board — one read and one write, and for a page board that document can be large. That is the price
of a mark that survives a restart, and it is paid once, only when the reviewer really comes back to
a board that had been announced; every later report on that board, and every ordinary report on any
other, writes nothing. A report naming a `watcher` this board has no live
subscription for stops before the rule is consulted at all.

The daemon ORs this flag across every Watcher currently subscribed to a board — two tabs on it
count as looking if either one does — and the flag is held only as long as its SSE connection is:
closing the tab (or the connection dropping) removes it, which is what makes "a tab that goes away
stops counting" true with no separate timeout.

A Watcher that has subscribed but not yet reported is **unknown**, not attended: it holds a banner
back (a tab that has only just connected is what a reconnect looks like) but it does not count as
the reviewer having come back, so it cannot end an absence. The page closes that gap in one round
trip — it reports the moment the stream hands it a `watcher` id — but the distinction is
load-bearing: without it, a buried tab's reconnect would clear the announced marker off a board
nobody had looked at, and that tab's own "still hidden" report a moment later would announce the
same absence a second time. Nor does an unreported Watcher hold a banner back: the stranded rule
asks only whether one has *said* it is looking, so holding `/events` open and saying nothing — which
needs only a read credential — cannot mute a board. A tab that drops and reconnects inside the grace
is silent because it reports, not because its socket exists.

## `POST /api/board/:id/activity`

```js
{ round: 1, 2, 3… }
  -> 200 { round, awaitDeadline, moved }
  -> 429 { error, retryAfterMs }
```

The page reporting that the reviewer did something on `round` (ADR 145): an answer change (an
option, a multi-select toggle, a rank move, a rendered-variant pick, Defer), a typed answer or
note, or a saved comment, sent only while the round is open, awaited, unlapsed and carries
`movingDeadline`. Never a focus, a visibility change or a scroll: a tab left focused overnight is
not a reviewer working on the round.

The page sends the first change at once, then at most one report per round every 5.25 s
(`ACTIVITY_GAP_MS`, src/ui.mjs: the daemon's interval below, which its script carries, plus 250 ms),
carrying the window's last change at its end; a failed or 429 report is dropped, and the next
change reports again. It applies the `awaitDeadline` it gets back off its own report, off the
`deadline` event (see "SSE events") and off a reconnect snapshot, forward only -- never moving a
round's countdown earlier.

`moved: true` when the round is open, awaited, minted `movingDeadline` (see "Board document"), its
deadline has not passed, and now plus the wait timeout (`CLAUDE_BOARD_TIMEOUT_MS`, default 50
minutes) is a minute or more past it (a fortieth of the wait, when the wait is shorter): its
`awaitDeadline` becomes that, the board and `pages/<id>.html` are written together, and the move is
published as the `deadline` event (see "SSE events"). `moved: false` otherwise, and nothing is
written: a report that would gain less, the commonest one while the reviewer types, a round from a
poster that waits on a fixed cap of its own, a round nothing awaits, and a lapsed, sent or abandoned
round all keep the deadline they have.
`awaitDeadline` is the round's deadline after the report, moved or not.

One report per round is taken every 5 s (`CLAUDE_BOARD_ACTIVITY_MIN_MS` overrides, for checks, and
the page's script carries the daemon's value, read when it starts):
inside that, the answer is a **429** carrying `retryAfterMs`, the time until the next is taken, and
nothing moves. A report answered 200 counts, moved or not; the interval is held in memory, so a
daemon restart lets one report through early. **404** for an unknown board, **400** for a `round`
that is not a positive integer or not on the board.

Authenticated as `submit` is: the session cookie with its same-origin checks, or the secret (see
"The browser session cookie"). A forged report keeps a session waiting longer on a round it is
already waiting on; it answers nothing.

## The stranded banner

The daemon raises one native notification for a board no Watcher is looking at, carrying either an
open awaited round or — when its own auto-open was Suppressed — its first round, awaited or not
(CONTEXT.md "Stranded"; ADR.md entries 55, 58 and 92). The second half is what covers a Suppressed
content-only board, a page board posted without wait: nothing on it is awaited, no tab was opened
for it, and without the banner it would land in silence. It is spent on round 1 and only round 1,
so it can never buy a board a second banner; it is spent outright the first time the reviewer
reaches the board, so a board opened and closed is never announced afterwards; and it covers only a
round that never carried an `awaitDeadline` at all, so a round whose wait has *lapsed* — which
keeps `status: 'open'` for good — stays the awaited case and is not announced as a content-only
one. A first round already abandoned earns none of it either. The mark is per round and
permanent for the life of that round (ADR.md entry 74) — narrowed by one exception (ADR.md
entry 97): an amend to the round the mark currently names moves the mark back to that round's
number minus one, with the gate forced open, so the amended round is watched exactly like a new
one and may ring again for content the reviewer has never seen. Moved, never cleared outright —
a board can carry more than one awaited-open round at once (an awaited page round beside a later
question round, ADR.md entry 45), and clearing the mark to nothing reopened every round at or
below the one just amended, not only that one, so an OLDER round already announced rang a second
time while the round actually amended stayed silent. And gated on the board being genuinely
unattended when the amend lands: one the reviewer is currently on, or inside its look-away
window, is left entirely to the ordinary Attended/return-gate handling below, which needs the
mark undisturbed to open the gate on. It is re-decided after
every event that can change the answer — a round landing, a Watcher arriving or leaving, an
`attended` report, a submit, an amend to an already-open round, a deadline moved by an `activity`
report (ADR 145) — never polled, and it fires
after a grace of 5000ms (`CLAUDE_BOARD_STRANDED_GRACE_MS` overrides, and the launcher passes
it through), so a tab that is merely reconnecting, or one about to open on its own for the
thread's first round, is never mistaken for an absent reviewer.

A board is Attended while a Watcher reports its tab focused, **and for two minutes after that tab
last had focus** (`CLAUDE_BOARD_ATTENDED_WINDOW_MS` overrides, and the launcher passes it through;
ADR.md entry 73). A tab that is focused right now has no clock on it at all, however long it sits
there — there is no idle detection, and nothing reads the reviewer's keyboard. Because no event
fires when a window expires, the grace a board is armed with is the grace *plus* whatever is left
of that window. The window is per Watcher and dies with the tab, so closing the last tab strands
the board on the bare grace; it survives a reconnect only because the page reports `sinceFocusMs`
with every `attended` report, and a fresh Watcher seeds its stamp from that rather than from the
fact of being connected.

One banner per **round**, once, ever (ADR.md entry 74) — unless that exact round is later amended
while the board is unattended, which moves the mark back one and lets it ring again for the
content that changed (ADR.md entry 97); an amend while the board is Attended does not. Further
rounds landing on a board that has announced anything add nothing, and neither does the announced
round being answered, abandoned or lapsing — a round becoming the oldest waiting one is not a
reviewer coming back. Returning takes the banner
off the screen and lets the board announce a round it has never announced; it never un-announces
the round already marked. The click carries the board's own URL plus the `#stranded-round`
sentinel, which resolves to the oldest round still waiting at the moment it is clicked (not
`#open-round`, which resolves to the newest open round and belongs to the index's live-row links).
The URL is built from the socket the daemon is bound to and never from the `Host` header, and the
bound port crosses to the launcher as its own argument so the two can be checked against each
other.

The banner is recorded on the board document as `strandedBanner`,
`{ at, until, round, about, rounds, returned, pid } | null`: when it went up, when the process serving it will exit
and withdraw it (the round's deadline as stored when the banner went up, a moved one included, or
the launcher's hard ceiling, whichever is sooner — a
Suppressed board's content-only first round has no deadline at all, and that ceiling alone bounds
it), the highest round announced — the **mark**, permanent for the life of that round unless an
amend to it moves it back one (ADR.md entry 97) — the round the banner is for (`about`: the mark,
except for a round a hand-over reopened below it, whose banner leaves the mark where it stood; a
daemon holding no handle on the banner's process withdraws it when that round is sent, and a record
from before the field reads its mark as that round) — every round a banner has named (`rounds`, in
round order: a round a hand-over reopened at or below the mark earns a banner only when it is not
among them, ADR 151; a record from before the list has none, and its mark alone decides), whether
the reviewer has returned since, and the pid of the process serving the click. It is stripped from everything a
client sees, so `pages/<id>.html` stays equal to a full render of the stored board, and the served page
that render with the rounds off screen held (ADR.md entry 164). A daemon restart reads it
back and does not re-announce; a record written before `returned` existed reads as a shut gate.
A banner already up when a report moves the deadline keeps the lifetime it went up with, since its
process takes its lifetime once, at launch; a report comes from a tab the reviewer is working in,
whose `attended` report takes that banner down anyway.

The gate opens exactly one way: the reviewer returns, meaning a Watcher *reports* its tab focused.
Nothing else does — not a round ending, not the banner expiring off the screen, not a daemon
restart. It is read lazily off events the daemon already handles; there is no timer on
`awaitDeadline`.

A daemon restart, on either path, is not a return. Killed outright, the daemon leaves its child
orphaned with the banner still up and the record on disk. Stopped gracefully, it SIGTERMs the child
— so the banner goes off the screen — and leaves the record standing with only its `pid` cleared,
since that pid now names a process it has just killed. Both mean the same thing to the successor:
this board has been announced, and nothing more is raised for it until the reviewer comes back.

Nothing else ends it. In particular a banner that has expired off the screen still counts as this
board's one announcement while the round it named is awaited, so **a reviewer who dismisses a banner
without opening the board is told nothing further about it until that round's wait ends**. That is
criterion 7 read literally, and it is a deliberate trade: the alternative raises a second banner for
an absence the reviewer never came back from.

The daemon owns the process serving the click and kills it with SIGTERM — which is also what
withdraws the delivered banner — when the reviewer returns, when **the round the banner is about** is
answered (a board can hold two awaited rounds at once, and answering the other one leaves the banner
alone), and unconditionally when the daemon itself stops. The recorded pid lets a replacement daemon withdraw a banner it did not raise;
that is the one thing `until` is consulted for, since past it the child has exited and its pid has
been recycled. Signalling additionally requires that the pid is neither this process nor its parent,
that it is that executable, and that it started no earlier than the record did. The parent check is
the load-bearing one: the same path names every claude-board process, the supervising launchd job
included, SIGTERM to that one is relayed to the daemon, and a supervisor started by a restart is
*newer* than the record, so the start-time test does not exclude it.

## `GET /api/board/:id/wait?round=N`

A server-side wall-clock ceiling matching `CLAUDE_BOARD_TIMEOUT_MS` (default 50m, ADR 157): when it fires
the call returns 200 with a packet whose `status` is `timeout`, carrying whatever partial answers
the store holds. A client that disconnects ends the wait outright — nothing is written and the
poll stops.

**A round minted `movingDeadline` is waited on to its stored deadline instead** (ADR 145): the
deadline is read off the board on every poll (every 120 ms), so one an `activity` report moved is
the one that ends the wait, with the same `timeout` packet; the fixed cap does not, and a ceiling of
24 hours from the call does (`CLAUDE_BOARD_WAIT_CEILING_MS` shortens it, for checks). A wait the
ceiling ends sets the round's deadline to that instant before the write, so the round stops being
awaited: its page stops counting down, the waiting count drops it and a later `activity` report
moves nothing. A round without the flag keeps the fixed cap from the call's entry, which is what a
shim from before the field waits against.

**Secret-only, unlike every other GET.** `handleWait` writes -- it persists the board on the
timeout branch above and, on every branch, spends what the thread is owed once the response has
actually left: every undelivered comment is marked `delivered: true`, and every submitted round
whose answers this packet carried is recorded in `answersDelivered` -- so this is gated exactly
like a write: the secret header, never the session cookie alone. The only caller is `bin/mcp.mjs`,
which already sends the secret on every request, reads included.

## `POST /api/board/:id/collect`

```js
{ round: 1, 2, 3…, session?: { pid, procStart } | [ { pid, procStart }, … ], startedAt?: ISO time }
  -> 200 { board, thread, title, round, status, answers, comments, url, relayed?, delivered }
  -> 404 { error }   an unknown board, or a round not on it
  -> 400 { error }   a round that is not a positive integer, a `session` of another shape, or a
                     `startedAt` that is not an ISO time string
```

`session` names the caller: its session's process, or the processes it runs under, nearest first,
its session among them (the watch names these, its shell and the session that started it). It
decides one thing. A round a hand-over gave another session (it carries `handedFrom` or
`reopenedAt`, ADR 150, 151) answers only a caller naming that session, by its process or the id the
watcher's list holds for it: any other, and one naming no `session` (a watch from before it named
one), gets `status: 'abandoned'` with empty `answers` and `comments` and `delivered: false`, as on
an abandoned round, and nothing is spent. On every other round `session` changes nothing.

`startedAt` is when the caller's watch started (the watch sends it on every poll). A `/clear` keeps
the process, so after one the conversation that left a round and the one whose join reopened it
are the same `session`, and only time tells their watches apart: a round whose `reopenedAt` is
later than `startedAt` answers `status: 'abandoned'` in the same shape, nothing spent, so the
answer stays owed to the conversation the round was reopened under. A caller that sends no
`startedAt` (a watch from before it sent one) is answered by `session` alone.

The answer watch's poll (ADR 146; `bin/watch.mjs`, see "The answer watch" under "MCP surface"), on
a round whose wait ended unanswered. While the round is `open`, `status` is `'open'`, and once it
is abandoned `'abandoned'`: both carry empty `answers` and `comments`, `delivered: false`, and write
nothing. Once the round is sent, the answer is that round's packet exactly as `/wait` would build
it (`status` its `submitted` or `discuss`, `answers` and `comments` scoped to the round), plus
`delivered`.

A sent round is **spent** once the response has left, as a packet leaving spends it: the round
goes on `answersDelivered` and its comments are marked delivered, so no later packet on the thread
carries them. A board with no ledger yet adopts its other sent rounds into it on the way, as the
next packet would. `delivered: true` says a packet had already carried the round, the thread's
next one through the second exception under "Packet", so its session acted on it there: for a
round that asked something it reads `answersDelivered`, and for one that asked nothing, whether
each of its comments (at least one) was already delivered. It is also `true`, with nothing spent,
while a packet that read the round first is still leaving with it, and a packet built while a
collect holds the round carries none of it, so the two never both hand it out. A response that
never leaves spends nothing, and the round stays owed.

Secret-only, like every write off the cookie lists: a browser holding the cookie gets 401 and
spends nothing.

## The pomodoro routes (ADR 8, 20, 67)

Everything the table above does not say:

- **The pomodoro day runs 05:00 to 05:00 local** (ADR 67), and the document's `cycleDate` names
  which one it belongs to — the day's own date, so an interval running at 01:00 is still stamped
  with yesterday's. Crossing that boundary is a **rollover**: the whole loop ends, `timer` to
  `null` and `cycle` to `0`, the same clearing `reset` performs. Midnight is not a boundary, so a
  session worked past it keeps the pomodoros it has banked; nothing else ages a timer, so a pause
  at 09:00 resumes intact at 16:00. The hour is a constant in the source, not a setting.
  The rollover is applied **lazily**, by whatever next touches the document — every read included
  — so there is no scheduled job and nothing has to run while the machine is asleep. A read
  applies it to what the caller gets and writes nothing; the next write is what carries the
  rolled shape back to disk.
- `GET /api/pomodoro` returns the whole document (`src/pomodoro.mjs` `defaultDoc`) plus `now`, the
  daemon's own `Date.now()` at response time, so the page computes `serverNow - Date.now()` once
  and keeps subtracting that offset rather than trusting the browser's clock against a
  server-minted deadline. Every write route returns the same `{ ...document, now }`, reflecting
  the state immediately after that write — except `preview` and `notifyTest`, which return
  `{ ok: true }`.
- `ensure` is *ensure*, never *start*: a running, paused or mid-break timer **from the current
  pomodoro day** is left untouched, so a second session, a `/clear`, a resume or a session in
  another project is a no-op and starting mid-break does not cut the break short. A timer from a
  day that has ended is not one of those: the morning's first session rolls the day *and* starts
  a fresh work interval in the one call, so nobody has to clear last night's pause by hand. It is
  deliberately callable with **no body at all** — `readJsonBody` is never invoked on it — so a
  one-line `curl -X POST` from a shell hook works.
- `pause` converts the running interval's absolute `deadline` into a `remainingMs` snapshot and
  sets `paused: true`; `resume` reverses that (`deadline = now + remainingMs`), so the interval
  continues from where it froze rather than restarting. Both are no-ops where they make no sense.
- `forward` and `restart` both unpause a paused timer into a running one. `forward` applies
  `settleBoundary`'s own advance rule rather than a second bookkeeping path beside it, so a
  forwarded work interval still earns its break, a forwarded break still increments `cycle`, and a
  forwarded long break still resets it.
- `settings` **merges** a partial patch rather than replacing, and validates at this trust
  boundary: every duration and `longEvery` a finite integer in a sane range (`longEvery` at least
  1 — `settleBoundary` divides by it), `notify` a real boolean, and each of
  `cueWork`/`cueBreak`/`cueLongBreak` a name in the live cue set (`src/cues.mjs`) or `"None"`. A
  patch that fails is a **400** naming the offending field (`{ error }`) and writes nothing;
  unknown keys are dropped rather than stored or rejected. Changing a duration does not retarget
  a running interval — the new value applies at the next boundary crossing.
- `preview` takes `{ cue }` against that same closed set, with `"None"` a legal choice that
  previews as silence rather than a 400. It plays the file directly with `afplay`, so auditioning
  never raises a banner, and a newly selected cue kills whatever preview is still playing.
  `notifyTest` is the Notify checkbox's equivalent audition, and ignores the stored `notify`
  setting because the tick that triggered it has not been saved yet.

## The missions routes

The missions ledger (ADR 123): one record per piece of work, across its grill, direct and landing
sessions, at `$CLAUDE_BOARD_HOME/missions/<key>.json`, the key matching `^[A-Za-z0-9_-]{1,80}$`
(a spec's descriptor, such as `FRONT_AGENT`). A key off the pattern is a 400 on every route. Any
agent writes one, and nothing in it is case content: work names, phases, links and closing
summaries.

```js
Mission = {
  key, title, cwd?,
  phase,                     // 'grill' | 'direct' | 'landing'
  state,                     // stored: 'needs-you' | 'working' | 'waiting' | 'queued' | 'released' | 'parked'
  summary?,                  // at most 280 characters
  waitingOn?, next?,         // short phrases, at most 280 characters each
  prs: [ { repo, number, url, order? } ],          // the session names its PRs (a `state` is dropped)
  prFacts?: [ { repo, number, state, head, checkedAt, mergedSeenAt? } ],   // the watcher's, from GitHub (ADR 140);
                                                   // mergedSeenAt: when the board first recorded it merged
  steps?: [ { id, label, kind, holder, state, pr?, reason?, waitsOn?, doneAt? } ],   // the track, in order;
                                                   // written by `track` and `step` alone, see "The track"
  handStarted?: true,        // a work a session no mission launched started by its first `track`;
                                                   // set there alone, cleared by a launch
  boards: [ { id, url, at } ],                     // linked by a post; the last is the latest. Stored
                                                   // as posted, answered on the reader's own origin
  session: { id?, pid?, procStart?, name?, login?, startedAt, seenAt, typedAt?, ended?,
             left?,          // the sessions that left before it, until a join was handed their rounds
             reopened?: [ { board, round, awaitDeadline } ] }   // the rounds reopened under it (ADR 151)
         | { ended, leftAt, left? }  // the session left (`leave`)
         | null,
  takeover?: { by, pid?, procStart?, at },         // a join asking for the mission (`join`)
  droppedTakeovers?: [ { by, pid?, procStart?, at } ],   // askers whose takeover ended unbound, `at` the drop; at most 8
  handoff?,                  // a Handoff block, at most 4 KB
  fire?: { at, by },         // by: 'round' | 'card'; written by a Fire round's submit too, save one with a note or comment
  orders: [ { id, kind, text?, at, by, relayedAt?, ackedAt?, resentAt? } ],
                             // kind: 'stop' | 'comment' (by: 'card') | 'pm' (by: 'master-chief')
  queue?: { phase, prompt, login?, at },
  hangs?: [ { agent, at, outcome } ],              // hung calls the session's agent watch recovered:
                                                   // agent at most 80 characters, at a UTC ISO time
                                                   // to the millisecond naming a real date,
                                                   // outcome 'resumed' | 'replaced' | 'reported'; at most 20
  history: [ { at, phase, state } ],               // one entry per phase or state change
  createdAt, updatedAt, releasedAt?, retiredAt?,
}
```

**A view is what every read answers**: the stored record, its `prs` read through the facts, plus
fields derived on each read and never stored. `view` is where the mission stands (CONTEXT.md
"Mission state"), which places it on Flow and Boards:
`released` while stored released; else `waiting` while it is retired (its `retiredAt` parses,
ADR 147), whatever its rounds, its session or its `waitingOn`; else `needs-you` when a linked
board's newest round is open and asks a question or was minted awaited (a lapsed wait still counts; an older round left open does
not, ADR 134, unless a hand-over reopened it, ADR 155), or a step waits by its link (`reads` `you`
by its `open`, "The track" below, ADR 168), whatever its session is doing (ADR 140); else `parked` while stored parked (a
mission stopped at a spin-down, its session ended on purpose); else `stalled` when its session is gone (a
bound `pid` that no longer exists, or a reservation no `pid` or `id` bound within 5 minutes) or it
is stored `working` and has not been heard from for 15 minutes; else `working` while stored `waiting`
with agents or commands of its session's own still running (`running` in the snapshot, in the
session's turn or after it, never on a `blocked` one); else the stored `state`. A session
is heard from at its last heartbeat (`session.seenAt`) and at the time of the session watcher's
latest snapshot that lists it, by its `id` or by its `pid` and `procStart` ("The session routes",
ADR 36): a director idle while its owners work, or a session whose hooks a `/clear` dropped, never
stalls by silence while Claude Code lists it. With no snapshot held (the watcher down, or none since
the daemon started) heartbeats alone count. A bound `pid` that no longer exists while the snapshot
lists the session's `id` in another live process is not gone: the session runs on there (a resume
no launch made). `asking` is whether `view` is `needs-you` by a session's newest round that no hand-over reopened, that session
waiting on the PM, or by a step waiting by its link, so that work holds no working slot; it is `false` where only a reopened round holds the mission there, behind a
later round or still its session's newest, its session working on (ADR 155). `waiting` is the
newest round that holds the mission at needs you, `{ board, round, postedAt }` by board id, round
number and posting time, else `null`; a newer one than before is a new question to the notification
(ADR 128). Opening the mission goes to the one of those rounds that has waited longest
(`GET /track/:key`). `listedAt` is that snapshot's time while it lists the bound session, else `null`.
`running` is `{ agents, commands }`, what the bound session left running, while the snapshot lists it
`idle`, else `null`: a session in its turn, blocked, gone, parked or stalled, a retired work, or
nothing running.
`retired` is whether its `retiredAt` parses.
`gone` is `{ lastSeenAt }`, the session's `seenAt`, while that session is gone and the mission has
neither recorded its end, retired nor parked, else `null`. `rejoin` is `{ reason, since, id }` while the snapshot lists the bound
session needing `/mission` again and no heartbeat has come from it since `since`, else `null`:
`reason` is `'clear'` when its process is listed under another `id` (a `/clear`, which drops the
skill's hooks), `'resume'` when its `id` is listed in another process (a resume or respawn no launch
made), `since` is when a snapshot first listed it so, and `id` the id it is listed under, the
session to message. The session's own join or heartbeat
rebinds the new `id` or process, which clears it; the front page says "Session needs /mission again", and
the Master Chief asks that session to run `/mission <key>`. Each of `prs` carries `state`, `head` and `checkedAt` from the
latest fact for its repo and number: `state` one of `'draft' | 'open' | 'green' | 'red' |
'merged' | 'closed'`, or `'checking'` with `head` and `checkedAt` null before the first (a PR stored with a
`state` before facts existed reads that one instead). A `prs` read here writes back as read: the
write drops `state`, `head` and `checkedAt`. `live` is whether a session
holds the mission (ADR 129): bound or reserved, not gone, and the mission has not recorded its end
(stored `released`, or phase `grill` with `fire` set); silence frees only a session with no `pid`.
`track` is `{ count, done, current }` for a work with a track, else `null`: its step count, how many
read done, and `current`, the first step not done, as `{ n, id, label, kind, holder, reads, reason,
pr, waitsOn }` (absent fields `null`) with its `open`, `opens`, `link` and `running` when it carries them, or
`null` once every step is done. The stored `steps` come back only with `?steps=1` ("The track" below). `actions` lists what its open rounds ask by an action (ADR 125):

```js
actions: [ { kind, board, round, postedAt, question, choice } ]   // kind: 'fire' | 'merge'
```

one per `single` question carrying an `action`, in a linked board's newest round while it still
wants its answer as `needs-you` reads it: `board` the board id, `round` the round's number, `postedAt` its posting time,
`question` the question block's id, and `choice` option 0's label.

```
GET  /api/missions[?all=1][&steps=1]
       -> { missions: [View], tabs: [Tab], counts: { needsYou, working, waiting, stalled, released, queued, parked },
            live: { working, alive }, slotFree, retired: [key], onYou: [Entry], now,
            watcher: { up, lastAt }, spinDown: { on, at? } }
```

Newest change first. A released mission is listed until 24 hours after `releasedAt`, or always with
`all=1`. A retired mission is listed only while it has open work (ADR 147): a PR in its `prs` whose
latest fact is neither `merged` nor `closed` (no fact yet counts as open), or a `next` starting `release:`; its
`waitingOn` is no open work. With none it is listed nowhere, `all=1` included, and
`GET /api/mission/:key` still answers it until the prune deletes it, 30 days after `retiredAt`.
`tabs` and `watcher` are "The session routes"' below. `counts` are per `view` over the
missions listed, each tab added to its `state`'s count; `live` counts every mission holding a
live session, `working` those of them stored `working` and not `asking`, so one stored `waiting` whose
agents still run counts as alive alone, and one that reads stalled
or works on while a reopened round is owed counts, save one whose bound session the
watcher lists `interactive` in its own process: a tab the PM runs holds no slot (ADR 149).
`slotFree` is true while `live` sits under both caps, so a launch would not queue: a reader
waiting for a slot reads it, never the numbers. `retired` is the key of every retired mission, on the
list or not. Secret or cookie.

Each view here also carries where its pages are, off its boards' rounds, and with no track its marks:

```
pages = { go, landing,             // `/b/<board>#round:<n>` of its go page and latest landing, else null
          landings,                // how many landings it has, a landing's later briefs not counted
          opens }                  // { board, round } opening the mission goes to, the owed round that
                                   // has waited longest on the PM; null while it waits on none
marks = [ { name: 'Questions' | 'Go page' | 'Build' | 'Landing',
            state: 'done' | 'lit' | 'to-come' } ]   // the last two alone when it began at its build
```

`onYou` is what only the PM can move, the entries `/api/waiting`'s `onYou` counts and Flow draws:

```
Entry = { kind: 'mission', key }          // it reads needs-you
      | { kind: 'rejoin', key }           // its session needs /mission again
      | { kind: 'hang', key, hang }       // a hung call left for the PM, the newest
      | { kind: 'session', id }           // a tab stopped at what the PM clears
      | { kind: 'question', board, round, title, asks, id? }
                                          // a waiting round on a board of no mission, or of one that
                                          // is released or no longer stored; `asks` its questions,
                                          // `id` the tab that asked
```

```
GET  /api/mission/:key[?steps=1]    -> View; 404 { error } when absent. Secret only
POST /api/mission/:key              { ...fields } -> View
```

The write sets only `title cwd phase state summary waitingOn next prs handoff fire queue
retiredAt hangs`, each typed and capped as above; any other field, a wrong type or a value over its cap
is a 400 that writes nothing. A `prs` or `hangs` write replaces the whole list: the writer reads,
appends and writes, keeping the newest 20 `hangs` itself, and a view reads `hangs` as `[]` where
none was written and leaves off a stored entry that is not well formed. The front page shows each
call `reported` and not moved on from, no later entry naming the same agent, as a line, `Hung:
<agent>, 5 min ago, left for the PM`, newest first. `null` clears an optional field and is a 400 on `title`, `phase`,
`state` or `prs`. A mission that does not exist is created (phase `grill`, state `waiting`, titled
by its key, until the body says otherwise). A phase or state change appends to `history`, and
turning `released` stamps `releasedAt`. `state: 'landed'`, the name before ADR 130, is still
taken and stored as `released`; a record stored `landed` is rewritten as `released` (its
`landedAt` as `releasedAt`) at the daemon's start, and reads as `released` meanwhile.

```
POST /api/mission/:key/launch       { phase, login?, prompt? }
       -> { launch: true }          a session is reserved ({ startedAt, seenAt } now), and the
                                    mission moves to `working` in `phase`
       -> { queued: true }          ten missions' sessions working or fourteen alive, the others
                                    counted as `live` is: state `queued`, `queue` holding the launch
       -> 409 { error: 'live', session, silent? }
```

The one check that keeps a mission to one live session. The 409 names the live `session`, and
carries `silent: true` when that session reads stalled by silence while its process lives, which
is how a launcher tells a hang from a busy session. A launch ends the session it replaces,
finished, gone or silent, and that session's `pid`, `procStart` and `id` move to the new session's `ended`; a
queued launch keeps no session, only that `ended`, or the `left` of the sessions that left the mission
before it (`leave` below), until it launches.

```
POST /api/mission/:key/join         { id, pid?, procStart?, phase?, takeover?, now? }
       -> { bound: true, session, reopened?: [Named] }   bound; the mission is created when new
       -> { bound: true, session }                 with takeover and now: true, another live session bound, now replaced
       -> 202 { takeover: 'pending', session }     with takeover: true, another live session bound
       -> 400 { error: 'now needs takeover: true' }
       -> 409 { error: 'live', session }           another live session bound
       -> 409 { error: 'ended', session }          this is the session a launch replaced, not resumed
       -> 409 { error: 'bound elsewhere', mission, session }   this session holds another mission
POST /api/mission/:key/leave        { id, pid?, procStart? } -> { left: true, session }
       -> 409 { error: 'not bound', session }
GET  /api/binding?id=<session id>[&pid=&procStart=]
       -> { key | null, takeover: { by, at } | null, takeoverDropped: { key, at } | null,
            orders: [Order], handoff | null,
            rejoin: { reason, since, id } | null, reopened: [Reopened], spinDown: { on, at? } }

Reopened = { board, round, awaitDeadline }          // as the mission record holds it
Named    = { board, round, title, url, awaitDeadline }   // read off the boards at the join
```

**A session is bound to a mission by its own session id** (ADR 141), which the agent reads fresh
(Claude Code's `CLAUDE_CODE_SESSION_ID`), and by its process, `pid` and `procStart` (UTC
ISO-8601), which a `/clear` keeps while the id changes. No environment variable names a mission.
A join binds when no session holds the mission (`live` above), when the bound session is this one
(its id, or its `pid` and `procStart` both, which takes the new id; a `pid` alone names no one,
since the OS reuses a dead session's pid), or when the mission holds only a launch's reservation,
which it binds in place. A fresh bind moves the mission to `working`, in `phase` when given, and
the previous session's `pid`, `procStart` and `id` go to `ended`; the bound session joining its
released mission again moves it to `working` too. Two joins are refused whatever holds the
mission: the session `ended` names (a launch replaced it, and it has not left), and a session
bound to another mission that is not released, which is named, its own released mission's
rejoin included, so one session is never two missions' (it leaves the one it holds first). The session `ended` names, resumed in a new process,
is not refused: the same `id` with a process told apart from `ended`'s, its `pid` reused under
another `procStart`, or another `pid` once `ended`'s process is gone (`mission-launch --resume`
after stopping the old process). It binds, and `ended` is dropped, so its heartbeats land. The old
process itself, the same `pid` and `procStart`, or a new one while the old still runs, stays a 409.
Another live session bound is a 409 naming it; with `takeover: true` the join is recorded as
`takeover` and answers 202, the bound session reads it on its binding, finishes its step, writes
its handoff and leaves, and the leave binds the session that asked. With `now: true` beside
`takeover: true` the join binds at once instead, answering as a fresh bind does: the bound session
ends as a launch's replaced one does, its `pid`, `procStart` and `id` in the taker's `ended`, so
its join is a 409 `ended`, its binding names no mission and its board posts are refused; its
rounds are handed over to the taker and the mission's `handoff` stays for the taker to read. A
bound session whose own process is gone while its id runs on in another the snapshot lists (a
resume no launch made) ends in that process, so the resume is refused too. Any pending takeover
is dropped. A takeover dropped unbound (a bind at once, the next join after the bound session's
process ended, or a later asker's takeover in its place) is kept in `droppedTakeovers`, and the
asker's binding, while it is bound to no mission, answers `takeoverDropped: { key, at }`, the
latest: its wait is over, and a join tells it who holds the mission now. Its bind there, or a
takeover it asks again, drops the entry. Who may ask for one is the caller's call, never the daemon's. A bound session whose process
is gone holds nothing, so the next join binds whatever was pending. Never two sessions on one
mission.

A leave by the bound session, with no takeover pending, stores `session: { ended, leftAt }` and
moves a `working` mission to `waiting`; the session is one of `tabs` again ("The session routes").
The record that takes its place, a session bound or a launch's reservation or queue, carries
it in `left`, a list of `{ pid?, procStart?, id? }`, oldest first, and as nothing else: it is
not `ended`, so it may join again. A 200 join hands the rounds each session in `left` left
unanswered to the session that joined ("Hand-over" below, ADR 153) and drops `left` once every
board the mission links was read and handed over. A board that failed keeps `left` on the
record, and the next 200 join hands over again. Until then `left` moves with the record: to the
one that takes the place of a session that was bound and never joined, or whose join failed on a
board, and into `{ ended, leftAt, left }` when that session leaves, the session named `ended`
there joining the list after it. A leave that lands a takeover hands the rounds over to the
session it binds, as a join does. No join's or leave's answer carries `left`.
Any other session's leave is a 409. The binding is read off the stored records alone, nothing
derived and no board read, for a hook that asks every minute: the mission the session is bound to
(a released mission, a bare reservation and a session that left bind no one), its pending
`takeover`, the `pm` orders it has not marked seen, its `handoff`, its `rejoin` as the view
reads it off the snapshot in memory, and `reopened` (below), `[]` when none. Either `id` or `pid` is
needed, else a 400; a `pid` names the session only with its `procStart`. Secret only, the binding
included: it carries the PM's words.

**`reopened`** (ADR 151) names each round reopened under the session and still waiting on the
PM, in board then round order: `board` the board id, `round` its number, `awaitDeadline` when its
wait ends. A 200 join carries it on every join while such a round waits, the rounds that join
reopened included, and omits it when none does; there each entry also carries `title`, the
round's, and `url`, the board's page on the origin the join came in on. The binding carries the
list as the session's latest join, or the takeover that bound it, recorded it on the mission
(`session.reopened`), which holds neither a round's text nor a url, less a round sent or closed
since, read off its board; one lapsed since is still listed there until the next join:
a takeover's taker, whose own join answered 202, reads its rounds here. Each is the session's
round from then on ("One board per mission" below).

```
POST /api/mission/:key/session      { pid?, procStart?, id?, name?, login?, typed?, beat? } -> { session }
       -> 409 { error: 'live', session }
       -> 409 { error: 'not bound', session }      with beat: true, not the bound session
```

Binds a session, or heartbeats the one bound (`seenAt` now); a hook calls it at every turn's end,
and `typed: true` also sets `typedAt`, the PM having typed in the session.
The bound `pid` under a new `id` (after a `/clear`) is a heartbeat that takes the `id`, and the
bound `id` in a new process once the bound one is gone (a resume) is a heartbeat that takes the
`pid` and `procStart`; a bind or beat from the bound session carrying a `procStart` fills one the
record lacks. A gone process is one whose `pid` runs no longer or, its `procStart` known, runs a
process started at another second (the OS reused the pid), here and wherever `ended`'s process is
read. A different `pid`, or a different `id` when the bound session has no `pid`, while the bound session
holds the mission is a 409, and so is the `pid` or `id` of the session that ended before this
launch, unless it is that session resumed in a new process as a join reads it, which binds and
drops `ended`; a different `pid` or `id` once the bound session is gone, or silent with no `pid`, starts a
fresh session. With `beat: true` it is a heartbeat only: a caller that is not the bound session
(matched as a join is), a bare reservation included, is a 409 `not bound` that writes nothing.
An absent mission is a 404.

```
POST /api/mission/:key/order             { kind: 'stop' | 'comment' | 'pm', text? } -> { order }
POST /api/mission/:key/order/:id/ack     {} -> { order }
POST /api/mission/:key/order/:id/seen    { id, pid?, procStart? } -> { order }
       -> 409 { error: 'not bound', session }
POST /api/mission/:key/order/:id/resent  {} -> { order }
```

An order is a Stop or comment from a mission's front page for the Master Chief to carry to the session (ADR 125), or
`pm`, the PM's own words the Master Chief carries to the bound session word for word (ADR 141),
stored `by: 'master-chief'`. Its id is `o_` and 16 hex digits. A comment and a pm order need
non-empty `text`, at most 4 KB. Such an order is the one mission write the browser's cookie may
make; a pm order wants the secret. The ack, secret only, is the Master Chief's: it sets
`relayedAt` once. `seen` is the bound session's own acknowledgement, matched by its id or its
process as a join is: it sets `ackedAt` once, which the front page shows on the PM's newest order, and
another session is a 409. `resent` sets `resentAt` once, the Master Chief having sent an unseen
order a second time. A repeat of any keeps the first time. An absent mission or order is a 404.

```
POST /api/mission/:key/facts    { prs: [ { repo, number, state, head, checkedAt? } ] } -> View
POST /api/mission/:key/recheck  {} -> View
```

`facts` is the session watcher's reading of the mission's PRs on GitHub (ADR 140), secret only:
`state` is the PR at its `head` commit, one of `'draft' | 'open' | 'green' | 'red' | 'merged' |
'closed'`, `closed` being a PR closed without merging (ADR 147), `head` the commit, at most 200
characters, and `checkedAt` an ISO time, now when absent. Each fact
replaces the one held for its `repo` and `number`, a fact for a PR the mission does not list is
dropped, and the facts leave `updatedAt` as it was. Any other field, a wrong type or over 50
entries is a 400 that writes nothing. `recheck` is the front page's Check again, by the secret or the
cookie: it writes nothing, drops the daemon's cached missions overview so the next
`GET /api/missions` reads afresh, and answers the view read now. An absent mission is a 404 on
either.

### The track

A work's track is its landing's steps, in order, stored on its record as `steps` and written by
these three routes alone: `steps` on `POST /api/mission/:key` is a 400, so a plain write never drops
or rewrites the list. `bin/track.mjs` is the command a session writes them through.

```
POST /api/mission/:key/track        { steps: [Step], session? } -> { key, track }
POST /api/mission/:key/step/:id     { state: 'done' | 'now' | 'waiting', reason?, open?, session? } -> { key, track }
POST /api/mission/:key/step/:id/done {} -> { key, track }

Step = { id,                         // ^[A-Za-z0-9_-]{1,40}$, unique in the list
         label,                      // at most 60 characters, not blank
         kind,                       // 'merge' | 'apply' | 'deploy' | 'script' | 'click' | 'check'
         holder,                     // 'you' | 'agent' | 'clock' | 'other' (another work)
         state?,                     // 'done' | 'now' | 'waiting' | 'to-come', to-come when absent
         pr?,                        // '<repo>#<number>' or a GitHub pull request URL
         reason?, waitsOn?,          // pr, reason and waitsOn at most 120 characters each
         open?,                      // an https link, at most 500 characters, on a step held by
                                     // 'you' and stored waiting: where the PM does the step,
                                     // stored as the URL it names (any case, spaces around it)
         doneAt? }                   // an ISO time, kept on a done step only
```

`track` sets the whole list, at most 20 steps; a malformed one is a 400 naming its first fault (the
step's index and id, then the field) and writes nothing. A step id the stored list holds keeps its
stored `state` and `doneAt`, and its `reason` when the write gives none and the state kept is
waiting, its `open` too while the step is held by `you`. An `open` on a step whose state, given or
kept, is not waiting, one that is not https or is over 500 characters, or one on a step another
holder holds is a 400 naming the step and the field; a full read carries `open` only on a waiting
step, so it still writes back. A new step set done without `doneAt` is stamped now. `waitsOn` reads `step:<id>` as a step
of the same work, `step:<key>/<id>` as another work's, `date:YYYY-MM-DD` as a date, and anything
else as free text; a `step:` or `date:` off its form is a 400, a link to a step not stored is not.
A merge step's PR joins the work's `prs` when absent, as `{ repo, number, url }` with the repo name
alone, and every step's `pr` is stored as `<repo>#<number>`, the list's key when it holds the PR; a
bare `<repo>#<number>` on a merge step that the list does not hold is a 400, since nothing names
its URL. The list holds a PR when an entry has its URL, or its number in a repo of the same name
(`api` and `acme/api` alike) unless both name an owner, by a URL or an `<owner>/` repo, and the two
differ (`acme/api#26` and `other/api#26` are two PRs). A `prs` write on the work keeps each PR a merge step names, unless
it lists that PR under another name: then the steps naming it, and its held facts, move to the
name the write gives, so a merge step read done stays done at its first time. `n`, `reads`,
`link`, `opens`, `running` and a `doneAt` beside a state other than done, which a full read carries, are taken and
dropped, so a list read writes back as read.

`step` moves one step: `waiting` needs its `reason`; a move to `done` or `now` without one drops the
stored reason. `open` goes only with a `waiting` move, under the checks `track` makes, and a move
without it drops the stored link. `done` stamps `doneAt` once, a repeat keeping it; leaving done drops it. An unknown
step is a 404, a bad state a 400. A merge step naming a PR is a 409 on `step`: its state is its PR's.

`done` is the browser's one write to a track: the Done beside a step's link on a card of Flow's On
you, by the cookie or the secret. It ticks a step that reads `you` by its link (held by `you`,
stored waiting with an https `open`, not done, its `waitsOn` naming no step not stored and no loop),
as a move to `done` does, dropping its reason and link; any other step is a 409, an unknown one a
404. Like every mission write it publishes `missions` on the daemon-wide stream, so every
open view follows.

All three are a 409 on a work stored released, or retired, writing nothing, and `step` and `done` a
404 on a work not stored. A hand-started work that reads `released` only for having no step left takes `track` and `step`: its
session can add the step it missed. All three answer `{ key, track }`, `track` as a view carries it, never the list. `session`,
`{ id?, under? }` with `under` at most 8 `{ pid, procStart }`, names the caller: on `track`, the
session the watcher's snapshot lists as the nearest process in `under`, by pid and start, else
under `id`.

`track` from a caller bound to another mission, as that listed session or by its `id`, is a 409
`{ error, mission }` naming it: one session is one record's (ADR 141). A released mission, and a
hand-started work with no step left, bind their session no longer, here, on `join` and on
`GET /api/binding`: the PM's tab goes on to its next work, the finished one keeping its record and
its session entry, so a step of it reopened or added binds that session back. Once the session is
another record's, by a `track` that leaves it bound there, a 200 `join` or a `leave` that binds
it as the takeover's asker, each finished
hand-started work it was bound to gives it up as `leave` records it (`session: { ended, leftAt }`):
a step of it reopened after that reads `parked` and binds no one. On a key with
no record, `track` from a listed caller starts a hand-started work: a new mission's record titled
by its key, stored with `handStarted: true`, bound to that session as `POST /api/mission/:key/session`
binds one, and linked to every board that session posted and no mission holds, each board then
holding the work as a mission's board does (its `mission`), so a round it left waiting on the PM
is the work's, its next post lands on the newest, and each page draws the work's outline. With
no `session`, no snapshot (the watcher reads down) or no listed match it is a 404 naming which.
An empty `steps` on a hand-started work, the write that would start it or a later one, is a 400
that writes nothing: its record is pruned only once a last step is done. No write sets or
clears `handStarted` but a launch, which clears it; `POST /api/mission/:key` cannot name it. A
Stop or comment on a hand-started work is a 409: its session is the PM's own tab,
and the Master Chief, who carries card orders, passes a hand-started work by.

A hand-started work never reads stalled and its view carries no `gone` and no `rejoin`. With a step
not done and its session ended (left, or its process gone) or, stored working, silent, it reads
`parked`; with none left it reads `released` whatever its session does and leaves the list at
once (`?all=1` keeps it), its session listed in `tabs` again, save while a round of its own waits
on the PM, which reads `needs-you` on its listed card. Its session holds no launch slot. A step not done is open work on any record:
it keeps a retired work, or one released over a day ago, on the list, and a prune keeps its record
whatever its `retiredAt`.

`?steps=1` on `GET /api/mission/:key` and `GET /api/missions` gives each view `steps`, `[]` for a
work with none: every stored step with `n`, its place from 1, `doneAt` as read, `open` only when
it is https, and `reads`, derived on every read and never stored, the first rule that holds
(ADR 168):

- `done`: stored done; a merge step naming a PR when its latest fact reads `merged`, whatever its
  stored state, its `doneAt` then the fact's `mergedSeenAt`, the time the board first recorded
  it merged, kept by every later fact.
- `broken`: a `step:` link to a work or step not stored, or a chain of links over steps not done
  that comes back to this one.
- a retired work (its `retiredAt` parses), whoever holds the step and whatever it waits on:
  `nobody` on the current step, `to-come` on every later one. It asks nothing (ADR 147).
- `you`, by its link: holder `you`, stored waiting with an https `open`, wherever it sits.
- `agent`: stored now (never on a merge step naming a PR).
- `you`, by a round: the current step, holder `you`, while a round of the work waits on the PM
  (the round `waiting` names).
- `held`: a link to another work's step not done.
- `clock`: a date not yet begun, local time; or holder `clock` and no date to wait on.
- the current step, holder `you`, asking nothing: `preparing`
  while a session holds the work and the session watcher's snapshot lists it `busy`, or not `blocked`
  with agents or commands of its own still running (`running`; with the
  watcher down, heard from inside the 15-minute silence limit); else `queued` while its launch is
  queued; else `idle` while a session holds it, neither parked nor stalled; else `nobody` (no
  session, ended, parked or stalled).
- `to-come`: anything else, every later step whoever holds it, a link to a done step and a date
  begun included.

A step reading `you` also carries `opens`, what a click on it opens, link first:

```
opens = [ { kind: 'link', href, label: 'GitHub' | 'Link', host },   // its `open`; GitHub only
                                                                     // on the host github.com
          { kind: 'board', href: '/b/<board>#round:<n>', label: 'Board' } ]   // while a round is owed
```

A step reading `you` by its link puts its work at `needs-you` on Flow and in the missions
notification, as an owed round does, and Done (`POST /api/mission/:key/step/:id/done`, above)
ticks it, the browser's one write to a track. The PM's current step stored waiting with no `open`
and no round owed reads as its session does, its `reason` kept for the view to show.

A step reading `preparing` whose session's turn is over carries `running`, the view's own, on every
read and track answer: what the session left running, which the views say in place of "Agent
preparing it" (`3 agents at work`, `waits on a command it started`).

A step whose `waitsOn` is a `step:` form also carries `link`, resolved by the server so no reader
parses the wait again; one waiting on a date, on free text or on nothing carries no `link` field:

```
link = { key,      // the work the step it waits on belongs to: another work's, or this one's
         id, n,    // that step's id and its place from 1
         label,    // that step's label
         title }   // that work's title
     | null        // that work or that step is not stored: the step reads `broken`
```

A loop reads `broken` with its `link` set. The current step on `track` carries the same `link`,
on every read and track answer; the rest of the list only with `?steps=1`.

A step's link to another work reads that work's stored record: from the records the list holds, and
for a read by key from the store, only the works its links name.

Every write publishes `missions` on the daemon-wide stream ("SSE events"). A refusal is
`{ error }` with its status.

## The spin-down routes

One flag, in `$CLAUDE_BOARD_HOME/spin-down.json` while it is on and absent while it is off, that
the Master Chief's `/spin-down` sets. While it is on no session runs a merge, deploy or release
step; the sessions' own rules hold that gate, and the daemon only stores and answers the flag.

```
GET  /api/spin-down                 -> { on: false } | { on: true, at, by? }
POST /api/spin-down  { on: true | false, by? }   -> the flag as GET answers it
```

`at` is when it went on, `by` who turned it on, as written (at most 200 characters). Turning it
on while it is on keeps the first `at` and `by`; turning it off removes the file. Any other
field, an `on` that is not a boolean or a `by` off its shape is a 400 that writes nothing. The
read takes the secret or the cookie; the write the secret alone. A write publishes `missions`
on the daemon-wide stream, so an open Flow shows the flag at once.

The flag reaches every session without a message of its own: `GET /api/binding` carries it as
`spinDown: { on, at? }` whether the session is bound or not, so a successor launched or joined
during the spin-down reads it on its first binding read, and `GET /api/missions` carries the
same `spinDown`, which Flow shows as a line under its top bar saying merges are paused.

A mission whose session ends on purpose while its work waits (a spin-down, the PM's hold, a
date, another PR, data still to come) writes `state: 'parked'` as its last act, with
`waitingOn` what it waits for and `next` the line that resumes it (its front page shows it as
Resume). It reads `parked`, folded with the parked ones on Flow; while a round on its boards still
waits on the PM it reads `needs-you`, under On you. A parked mission never reads `stalled` or `gone`. A launch or a
join moves it on as from any other state.

## The session routes

The agent sessions running on the machine that no mission launched, reported by a session watcher
outside the daemon and shown as hand-started sessions (ADR 131, CONTEXT.md). The daemon finds no
session itself and reads no agent's folder: a watcher posts what it found. The list is held in
memory only. A session's `name` (its first prompt) and a blocked job's `reason` never reach the
store, a board or mission record, a log line or a notification, and leave with the session or a
daemon restart.

```
POST /api/sessions   { intervalMs, sessions: [Session] } -> { sessions: <count>, watcher }
Session = {
  id,                 // the agent's session id, ^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$
  pid, procStart,     // its process and that process's start (UTC ISO-8601), or both null
                      // for a blocked bg job with no live process
  kind,               // 'interactive' | 'bg'
  jobId,              // a bg job's id, or null
  cwd,                // absolute path
  login,              // the agent login it runs under, or null
  name,               // its live name, or null; cut to 200 characters
  status,             // 'busy' | 'idle' | 'blocked'
  reason,             // a blocked job's reason, or null; cut to 300 characters
  blockedOn?,         // a blocked session's wait the person clears: 'usage-limit' |
                      // 'browser-sign-in' | 'question' (an ask it still holds for the
                      // person), else null or absent; only on status 'blocked'
  lastActiveAt?,      // when the session last did anything (UTC ISO-8601), or null or absent
  running?,           // { agents: <n>, commands: <n> }, both given: what the session started that
                      // still runs, whatever its own turn does; null or absent when nothing does or
                      // it is not known. `status` stays the session's own turn
}
```

A full snapshot, replacing the list whole; secret only, never the cookie. `intervalMs` (1000 to
600000) is how often the watcher posts. At most 100 sessions, ids unique. A malformed snapshot is
a **400** naming the field and the entry's index, never a value, and leaves the list as it was. No
snapshot for two intervals (counted from the last, or from the daemon's start, assuming 30 s, when
none came) reads the watcher down and drops the list. A board older than a field refuses it as
unknown, so a watcher answered 400 for `running` posts without it until it restarts.

The same snapshot is what a mission's liveness reads beside its heartbeats ("The missions routes":
`listedAt`, `rejoin`, ADR 36): its ids, pids, process starts, `kind`, `status` and `running`, never a name, and when each session in its
process was first listed, counted from the daemon's start.

`GET /api/missions` (above) carries the list as `tabs`, and the watcher as `watcher`:

```js
tabs: [ { id, kind, jobId, cwd, folder, login, name, command,
          state,       // 'needs-you' | 'working' | 'waiting' | 'ended'
          yourTurn,    // true while waiting
          reason,      // a blocked job's, else null
          blockedOn, lastActiveAt,  // the snapshot's, else null
          running,     // the snapshot's on an idle session, else null
          leavesAt,    // an ended tab's: lastActiveAt plus 24 hours; else null
          rounds: [ { board, round, url } ] } ]
watcher: { up, lastAt }  // lastAt: the last snapshot's time, or null since the daemon started
```

A session a mission holds or held is never a tab: its `id` or `pid` is a mission's `session`'s or
`session.ended`'s, its `jobId` is the first 8 characters of such an id, or it posted a board that
belongs to a mission holding only a launch's reservation (a launch reserves a session before it
knows its pid or id). A session that left its mission (`session: { ended, leftAt }`) is a tab
again, a board it posted while bound staying the mission's (ADR 141), and so is the session of a
hand-started work with no step left (ADR 165). A blocked `bg` session with
no `pid` is no tab either when its `id`, or the id its `jobId` is the first 8 characters of, is a
mission's `session.id` or `session.ended.id`, left or not, and every mission naming it so is
`released` or held by another `id`; a launch's bare reservation is no other `id` yet (ADR 147). `folder` is the cwd's last segment; `command` the name's leading `/word`, else null. `state` is
`ended` for a blocked `bg` session with no `pid`, tied to no mission's `session.id` or
`session.ended.id` as above, with no `blockedOn` and a `lastActiveAt`. Every blocked `bg` session
with no `pid`, whatever its `blockedOn` and whatever it is tied to, leaves `tabs` 24 hours after its
`lastActiveAt`, read off the daemon's clock; one listed with none (a watcher older than the field)
never reads ended, and leaves 24 hours after a snapshot first listed it with no `pid`, counted from
the daemon's start. A round it asked on a board of no mission stays in `onYou` until it is answered, unless the job read `ended`. Else `state` is `needs-you` while a
round owed an answer (its session's newest on the board, or one a hand-over reopened, as a
mission's needs-you reads a round) sits on a board of no mission whose
`session.id` is the tab's, or whose `session.id` is null or names no listed session, with the tab's
pid and process start (a session resumed in its own process lists under a new id), or while the
session is `blocked`; else `working` while busy or with `running`, else `waiting`. A process start matches to the
second. `rounds` are those rounds, `url` on the origin the request came in on. Each tab adds one to its
`state`'s entry in `counts` (`needsYou`, `working`, `waiting`, an ended one `released`), so `/api/waiting`'s `missions`
counts match `GET /api/missions`; the launch caps' `live` counts no tab.

A session no mission launched takes no Stop and no comment: it is the PM's own tab, and nothing
carries an order to it. A mission it started refuses both too ("The track").

A change to what `GET /api/missions` shows of the list (a snapshot that differs from the last, the
watcher coming up or going down) publishes `missions` with `key: null` on the
daemon-wide stream; a snapshot repeating the last publishes nothing.

## Marking an already-open tab

Three marks, and no others (ADR 30): the unbadged board mark every page emits in its `<head>`
(`faviconLink`, `src/styles.mjs`); a **counted** mark drawn over it on a `round` push; and
`restFaviconHref`, on the index tab only, while the pomodoro is in an unpaused break. A pending
count outranks the rest mark outright. `document.title` is left alone.

The favicon mark is the only notice the page itself raises; a round nobody is watching for is the
daemon's own native banner instead ("The stranded banner", above), which is what a closed or
buried tab now relies on. Every part of the mark degrades silently: a failure anywhere leaves the
round pushed and the page working, just unmarked, and all of it is inert in readonly mode. Shim
side: printing the board URL in chat as the fallback that cannot fail.

## SSE events

`GET /api/board/:id/events`: a `text/event-stream` subscription, one per connected client, for
round pushes and submits on `:id`. 404s up front if the board doesn't exist; otherwise the response
ends on its own only at a heartbeat, below. Heartbeat comment lines (`: heartbeat\n\n`) keep it alive through idle
timers and proxies — invisible to `EventSource`'s message events, so they never surface as a stray
event. `CLAUDE_BOARD_SSE_HEARTBEAT_MS` overrides the cadence (default 15000), for checks only. Each
heartbeat judges the stream again, as the gates did when it opened: it ends a stream opened on the
away origin once the away name is not the one it was opened on, and any stream whose credential, the
cookie or the secret header, does not hold under the secret as it is now. A missing or empty secret
ends it at the second heartbeat that finds it so.

Six named events. `round` and `submitted` carry the page's own copy of the board, the same bytes a served
page inlines as `#board-data` (ADR 122), so a client can diff against its own last-known copy, plus
enough to apply the push without a reload. That copy is the stored board less `cwd`, the daemon-only
fields, and every html block's `html`, wherever the block sits; the block keeps its `sha`, which is
how a diff sees a stage change. A page carries each stage once, in its frame's `srcdoc`:

```js
event: watcher        data: { id, version }
event: round          data: { round, mode: 'new-round' | 'amend', blockIds, html, board }
event: submitted      data: { round, board, html }
event: awaitExpired   data: { round }
event: deadline       data: { round, awaitDeadline, reopened? }
event: missions       data: { key, now }      // the daemon-wide one, relayed as is
```

`missions` is the daemon-wide stream's ("The daemon-wide stream"), relayed so a tab on a stream of
its own hears it as one on the shared worker does: a page re-reads its outline and its
list of rounds (`GET /b/:boardId?outline`) when `key` is its board's mission or null, and on a board of no mission
when `key` names one, which may link it. Every write to a board publishes it with its mission's key,
so a round posted, sent or closed on one board reaches the open pages of every board that mission
links. A page linked to a mission reads it on a connect too, since the daemon replays none it
missed, or takes it from its catch-up, whose page carries it; a saved copy never re-reads.

`watcher` is the first thing the stream sends, ahead of any of the others, on every open and
every reconnect alike: a server-minted id naming this one connection (CONTEXT.md "Watcher"), which
the same tab then carries on every `POST /api/board/:id/attended` it sends (see below) so the
daemon knows which live connection an attended report is updating. It is not a credential — it
authorizes nothing on its own, the cookie still does that — only an identifier scoped to one open
stream and worthless once that stream closes. `version` is the board's as that connection joined, a
hash of the page's own copy of the board (`#board-data`): a page whose copy hashes the same reads
nothing on that connect, and any other re-reads the board once, as one given no `version` does.

`html` is a pre-rendered fragment covering exactly `blockIds` — never the whole page — so the
client only ever inserts or replaces that much DOM: `renderRoundSection`'s output (a full
`<section class="round">` wrapper) for `mode: 'new-round'`, or one `renderBlock` call per touched
id (no wrapper) for `mode: 'amend'`, since the round section already exists client-side.

Every stage frame names its content by its block's sha, `<iframe class="html-stage" … data-sha="…">`.
A push sends a stage every tab showing the board already holds **held**: the same frame with no
`srcdoc`, marked `data-held`. An amend holds, in each block it re-posts that already sat in the open
round, each stage that block held before it (keyed on the sha, since an amend re-mints the ids of the
blocks nested in a block it re-posts); a block it adds holds none, whatever stage it carries, and a
new round holds none. The client keeps its live frame wherever a push's markup names the same
`data-sha` in the same place, making the markup over around it rather than replacing it, so the mock
keeps its state (a paused video its second); a frame that names a new sha goes in as it came. A held
frame no live frame can stand for is filled from `GET /b/:boardId?stages=<sha>,...`, naming the shas
of the frames left held, which serves the frames of those stages alone, no page around them; the
client puts each into the held frames that name its sha. So a push and a later full reload carry the same `board` bytes and the same
markup, but for a held frame, empty in the push.

A push holds stages only for a subscription that declares it can fill a held frame, by opening the
stream as `GET /api/board/:id/events?stages=held`, as today's page script does. A subscription that
declares nothing is a tab still running a page script from before held frames: its pushes carry every
stage whole, and their `board` keeps each html block's `html`, the copy that script holds and diffs
against (its diff sees a stage change through the html). Its catch-up read, a script's fetch of the
plain `GET /b/:boardId` (`Sec-Fetch-Dest: empty`, never sent by today's script), inlines that same
copy, so it replaces no stage that did not change. A navigation to the plain route gets the page as
served.

`submitted` fires on every submit, to every connected client including the one that just
submitted, so a second tab sees the round go sent — and read-only, if that page is the one it is
showing — without reloading. Its `html` is the re-rendered `<section class="round">` in sent/history
form, every stage in it held, since a submit changes no block; without it a client that did not
submit would show its own unsent, in-progress state as if it were what was sent. A client that
receives no `html` must fall back to disabling the round in place. The page that sent has the
same payload in its Send's answer too (`POST /api/board/:id/submit`'s `submitted`), and applies
whichever of the two lands first; a tab that missed both takes the round on from its catch-up
(below), the same way.

`deadline` is also what a hand-over sends for each round it reopens (ADR 151), on the board's
stream with `reopened: true` and, with `board` and no `reopened`, on the daemon-wide one, beside a
`waiting` event there: the round's deadline moved to one wait from now, and its status back to
`open`. A tab already open re-reads the board on `reopened` (its catch-up, below) and takes the
round up again with no reload, whether it held it as lapsed or as abandoned: it counts down again,
its widgets and Send are live, a full-page round's frozen panel included, and what the reviewer
picked or typed there is kept.

`awaitExpired` is the one event that carries no board: it fires from `GET /api/board/:id/wait`'s
own timeout branch, at the moment that wall clock gives up, and is a wake-up nudge rather than a
second copy of anything. Everything a tab needs to decide "read-only now" is already in
`board.rounds` and its own clock (`roundIsCurrentlyAwaited`, `src/badge.mjs`), and the daemon has
by then cleared the round's `awaited` flag and persisted it, so a client that refetches instead of
recomputing sees the same answer. A client that misses it is not stranded — the page re-checks its
own deadline on a ~20s tick regardless, which is what an archive and a sleeping laptop rely on.

`deadline` fires when an `activity` report or a retry of a post moved a round's deadline (ADR 145),
to every tab of the board, the ones on a browser's shared stream included: `awaitDeadline` is the
round's new stored deadline, the one its countdown now reads. It carries no board: a move changes
that one field, so applying it is setting the round's `awaitDeadline` in the tab's copy. A tab that
misses it reads the moved deadline on its next catch-up. An amend's restart sends none: the amend's
`round` push carries the board copy holding it.

The client subscribes only when NOT running read-only from `file:` — the standalone archive stays
network-free.

**Resync on every open.** The stream carries no replay and the daemon emits no `id:` lines, so a
broadcast that lands while a client is disconnected (a sleeping laptop, a tab restored while the
agent is mid-amend) is lost permanently. So on **every** `open` of the subscription — the first
connection included — the client re-reads the board and diffs it against its local copy with the
same `computeBoardPatch` (`src/patch.mjs`) every push uses, replaying the difference through the
same apply path as a live push. A first connection with nothing missed diffs to nothing and
touches no DOM. The re-read is `GET /b/:boardId?stages=held`, the page with every stage held: it
inlines both the payload (`#board-data`, `resolveComment` already run over it, the same bytes as the
plain page) and the server-rendered markup for every round, and leaves out the stages the tab
already holds, so a page loads once rather than twice. A round the re-read shows sent that the
client's copy still has unsent is taken on as the `submitted` push it missed: that round's
`<section class="round">` in the page is the push's `html`, rendered from the same board with its
stages held alike, so the tab shows the answers that went out, not its own fields. Each round's sent
record is applied once, from whichever of the push, the Send's answer and the re-read lands first. A
dedicated JSON route would be leaner and can be added later without changing this rule.

### The daemon-wide stream

`GET /api/events`: the same `text/event-stream` shape as `/api/board/:id/events` above — the
`: connected` comment, the heartbeat cadence, the close/error cleanup — but not scoped to a board
and never 404s, because there is no id to fail to find. It exists for a subscriber with no single
board to open one under: `bin/menubar.m`, which has no `:id` at all, and the index page
(ADR 87), which lists every board rather than holding one. Every subscriber gets every event —
there is nothing to key subscribers by, unlike the per-board stream. No `watcher` event either:
nothing published here is per-connection.

```js
event: pomodoro   data: { settings, cycle, cycleDate, timer, now }   // same shape as GET /api/pomodoro
event: waiting    data: { total, now }                               // same total as GET /api/waiting
event: missions   data: { key, now }                                 // which mission changed; key null: the tabs
event: deadline   data: { board, round, awaitDeadline }              // a round's deadline moved (ADR 145)
```

`pomodoro` fires after every write under `/api/pomodoro/*` (ensure, pause, resume, reset, forward,
restart, settings) and, independently of any request, the instant a running interval crosses a
phase boundary on its own — the daemon's internal clock reconciling with nobody polling. `waiting`
fires whenever a round could plausibly have entered or left the waiting set: a round posted or
amended into an awaited state, a submit, an abandon, or a wait's wall clock lapsing. It carries
only the count, not the rows — a client that wants the rows still asks `GET /api/waiting` for them.

`deadline` is the board stream's `deadline` (above) with the board it is about, for a page listing
every board's countdown: it fires on every move an `activity` report or a retry makes. A move leaves
the waiting count where it was, so no `waiting` goes with it; an amend's restart sends no
`deadline`, and the `waiting` its post publishes is what a listing re-reads it on.

`missions` names one mission whose view may have moved, and nothing else: a subscriber re-reads
`GET /api/missions` for it. It fires on every write under `/api/mission/:key`, on every `waiting`
caused by a board linked to a mission (its rounds decide whether it reads needs-you), and from the
daemon's missions watch (ADR 128), which reads every mission each 30 seconds and publishes a
derived change no write made: a session whose process died, or one gone silent past 15 minutes.
A needs-you mission whose `waiting` moves to a newer round is spoken again.
A read between the watch's ticks can therefore see a stall before the event says so. With `key:
null` it names the hand-started sessions instead ("The session routes"): a changed snapshot, the
watcher up or down, or a round on a board a session posted.

### The shared stream

`GET /api/stream` (ADR 144): one connection per browser, held by a SharedWorker
(`src/stream-worker.mjs`) for every board tab and index tab of that browser, so a reviewer with
more tabs open than Chrome's six connections per host never leaves a page waiting for a slot. Same
`: connected` comment, heartbeat and cleanup as the streams above. Every frame is an unnamed
`message` event whose data is one JSON object:

```js
data: { to: null, event: 'stream', data: { id } }          // first, naming this stream
data: { to: null, event: '<name>', data }                  // a daemon-wide event, as on /api/events
data: { to: '<watcher>', event: 'watcher', data: { id, tab, version } }  // a tab's Watcher, ahead of its pushes
data: { to: '<watcher>', event: '<name>', data }           // that Watcher's board event, as on /events
```

The worker hands every board tab the daemon-wide `missions` too, as its own `/events` relays it.

The worker registers each board tab with `POST /api/stream/:id/watch { tab, board, held }`; the
daemon subscribes a Watcher on that board, writes its `watcher` frame down the stream and answers
its id. The tab hears `open` and then `watcher`, `{ id, version }`, as a tab holding its own
`/events` stream does on each connect, reports `attended` under that id and reads the board only
when `version` differs from its own copy's (see "SSE events"). The answer and the frame name the
same `version`. `tab` names that one registration of the tab, and the worker hands a tab only the
`watcher` frame naming its current one; a registration superseded before its answer lands is
unwatched. A reconnect is a new stream: the worker registers every tab again.

Presence is judged from beats. Each tab holds a Web Lock for its life and beats the worker every
5 s; the worker drops a tab when its lock frees, on its `pagehide`, or after 75 s without a beat
(past Chrome's once-a-minute timers in a tab hidden five minutes), sending `unwatch`; a beat from a
tab it no longer holds (one dropped while the machine slept, or one shown from the back/forward
cache after its `pagehide`) registers that tab again, and a hello on the same port beside it
registers nothing more: one showing is one Watcher and one `watcher`. It beats the
daemon every 5 s naming every Watcher it holds; the daemon drops a Watcher no beat has named for
20 s (`CLAUDE_BOARD_STREAM_BEAT_TTL_MS`, for checks), and every Watcher of a stream that closes.
Each drop asks the stranded rule again, as a closed `/events` stream does.

The worker answers every hello and beat, in order. A tab whose worker has left a hello or beat
unanswered a full beat (one said by the last beat, still unanswered at the next), or the beat the
tab says on showing again unanswered two seconds on, takes the worker for ended (Chrome tells a
tab nothing when its worker crashes) and opens a fresh one of the same URL and name; its hello
there registers it again, so it hears `open` and re-reads the board. A beat said since the last
one is not yet late: Chrome runs a hidden tab's overdue beat the moment it shows again, ahead of
the answer to the beat it said on showing.

A browser with no SharedWorker opens `/api/board/:id/events` and `/api/events` per tab, as before,
and so does a tab whose fresh worker fails to load (an `error` before any answer: its script's
name went with a daemon update, and that URL now answers 404).

## Stage postMessage channel

The page's second wire contract, between the board page and an `html` block's sandboxed stage.
`src/render.mjs`'s `stageAgentScript` is the stage half -- joined, on a stage that carries a
diagram, by `stageMermaidPrelude`'s engine facade, which speaks the same channel for the
`mermaid` type alone; `src/ui.mjs`'s message listener is the
parent half. Rationale for the isolation model lives in `SECURITY.md`; this section owns the
message tables and the two validation rules.

The frame carries `sandbox="allow-scripts"` and no `allow-same-origin`, so its browsing context
has an **opaque origin**: `frame.contentDocument` throws or returns null from the parent's side,
and a script inside the mock cannot reach the parent's window or document at all. The parent
therefore cannot read an element's text, build a step path, or draw a pin from the stage's live
layout. Everything it used to do by reaching in now happens over this channel, and nothing else.

Every message is a plain object carrying `cb: 'cb-stage'` — a marker namespacing this channel
from anything else that might postMessage this window (an extension, devtools, a future feature)
— and a `type`.

### Stage → parent

| type | payload | meaning |
| --- | --- | --- |
| `ready` | — | listeners attached. Sent at the end of the agent script, and again every 150 ms, for 12 seconds at most, until the first `mode` arrives, since the stage can run before the board's own script listens |
| `hover` | `{ ref, tag, text }` | innermost element under the cursor, or `ref: null` on mouseout. The stage also applies its own outline locally |
| `click` | `{ ref, tag, text, words, time?, box?, heading, holds, node?, typing?, whole }` | step path plus **raw** tag/text, never a composed hint, and where the part stands. On a `<video>`, `text` is its identity (`aria-label`, else `title`, else empty) and `time` the whole second it shows. The rest, and the empty spot: "What a `click` says" below |
| `around` | `{ requestId, ...click's fields }` | response to `around`: the nearest element round the asked one that is at least 8px wider or taller, or the whole mock where nothing short of it is. Never a `time` or a `node` |
| `link` | `{ url }`, `{ top, picture? }` or `{ top, scrolled: true, picture? }` | `{ url }`: "the reviewer clicked this `http`/`https` address inside me", which the board opens in a new tab. `{ top }`, no `url`: "the reviewer clicked an in-page anchor I have nothing of my own to scroll to; its target sits this far down my viewport", which the board scrolls itself to. `{ top, scrolled: true }`: "I scrolled to an in-page anchor myself; its target now sits this far down my viewport", which the board scrolls to only if that spot is hidden: under its header, or within the same clearance of the window's bottom edge or past it (ADR 113 and 119, and "Links inside a stage" below). `picture` is there on the answer to a `picture` message, its `id`: one for a picture the reader has since left scrolls nothing |
| `positions` | `{ requestId, positions, nodes }` | response to `locate`: per requested ref, `{left, top, width, height, words}` in the frame's viewport coordinates (the element's own client rect, and `words` where the words of its first line start and end, `{ left, right }`, or `null`), or `null` if the ref no longer resolves. For an element in a kit page's closed row, or in a tab not picked, the row's heading or the tab. `nodes` answers the ask's `nodes` in its order: the box of each, or `null`. Numbers and null only |
| `height` | `{ height, view, loaded }` | the height this whole document needs to show with no vertical scrollbar, `view`, its window's height when it measured (see below), and `loaded`, false while its pictures are still coming in. None is sent from a frame with no width, one inside a closed fold say. One sent before the first `mode` came is sent again then, and so is an open `modal`: nobody may have been listening |
| `parts` | `{ parts, steps, headings? }` | where this page's parts (`data-part`) and Show steps (`data-bit`) stand: each a list of `{ top, height }`, in document order and in this document's pixels. Positions alone: the names, and what sits in a `data-own` or `data-hood` element, the board reads from the page it stored. `headings` is there only where no element is a part: the same for each `h1`, `h2` and `h3` with words in it. Sent by any stage that names one or has a heading, with the height report that finds a position changed, and again after each `mode` |
| `key` | `{ key }` | "this navigation key was pressed while I hold the focus": `ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`, `Escape` or `t`. Not sent from a field, a player or an open dialog, with a modifier, or once the page has taken the key itself |
| `opened` | — | the reader opened or closed one of this kit page's closed rows (`<details class="row">`) or turned a tab, never for what Show opens. The board asks where its pins stand again |
| `scroll` | `{ top }` | "I am at this offset". Sent when the page or the pane that scrolled last has moved, sideways too, since what the board draws over it has moved then |
| `modal` | `{ open }` | "a modal dialog of mine reaches into your top band" (`true`) or "none does any more" (`false`): a full-size view the mock opens over itself, whose own bar sits where a page board's top strip floats. Sent on each change, and only ever on a page board, since no other stage is told a band. The board marks the stage's block, and takes its top strip away while the mock on screen is marked. Known limit (ADR 152): the report is the stage's word, so a mock's script can post `open: true` with no dialog open and keep the strip hidden while its round is on screen. That costs the strip's own controls only: Send and the outline sit outside it, so the mock decides nothing by it |
| `mermaid` | `{ requestId, sources, config }` | "draw these diagrams for me". Sent only by the engine facade a diagram-bearing stage is given, and **repeated under the same `requestId` until answered** (see below) |

`ref` is a `buildSteps`/`stepsToPath` index chain from `document.body`.

**What a `click` says.** `box` is the part's client rect, `{ left, top, width, height }` in the
frame's viewport. `words` is what a name draws for the part (`saidWords`): its text, or
for one that shows none, or a sign alone, its `aria-label`, `alt` or `title`, or that of the button or link it is drawn in. `heading` is the number of the last
`h1`, `h2` or `h3` with words that opens before the part, `holds` that of the first it is or holds, each
its place among the headings of the stored page, which the board tells the frame in `mode`, and `-1` for
none or for one that is not among them. A press on a diagram drawn in the mock names the diagram's own element, `text` the words of the node
pressed or empty off every node, and `node` that node's rect. `whole: true` is an empty spot: the page round
the content, or an element at least 90 percent as large as the whole document, a video and a
diagram's node excepted.
It comes with `ref: null`, no words, no `box` and `-1` for both headings. `typing: true`, sent only on a page that is one
mock, says the press left the reader in a field of the mock's own: the box opens and leaves the focus there.

A frame sends a heading's number and never its words. It pairs the headings on its page with the stored
ones in order (`pairHeadings`), so one its script added has no number and moves no other's. The board
reads the words from the page it stored (`stageHeadings`), and names no section for a number out of range.

**A press with comment mode on** picks a part and does nothing else. The frame takes it on the window, on
its way down: pointer, mouse and touch, press and release, click, double and middle click. No listener of
the mock's hears it, save one the mock itself puts on its window for the way down, and what the browser
would do by itself (tick a box, open a `<details>`, select a text) is cancelled. A finger and the
wheel scroll as before. A kit row's heading, a tab and a Copy button of the kit work as with the mode off.
A page that is one mock alone opens with the mode on, so there `mode` says `shared: true` and a press does
both: it picks the part, and the mock has it too.

`click` carries raw tag/text rather than a hint because composing *identity in context*
(`composeHint`, `src/anchor.mjs`) needs the outer document's knowledge of whether this stage sits
inside a compare side, which the stage cannot see. The parent calls `buildHint` on what it
receives, through the same function every other content kind's click already uses. This is also
why `composeHint` needs no third copy embedded here: only
`buildSteps`/`stepsToPath`/`pathToSteps`/`resolveSteps`, `sectionAt`/`pairHeadings` for the headings, `partWords`, and
`videoIdentity`/`videoSecond` for a video's click, are, bound via `.toString()` from `src/anchor.mjs`, never hand-copied.

`positions` only ever positions a pin the parent already decided to draw from its own
server-verdict-derived comment list (`commentsWithPending`), never to decide *whether* a pin
exists.

`height` is measured by the stage, since the parent cannot reach its document: the largest of
the root element's box (the body plus any margin collapsed through it), the root's
`scrollHeight` once the document overflows the frame, and the body's own `scrollHeight`, plus
the viewport's horizontal scrollbar when there is one, rounded up. The first report waits two
animation frames for a real layout (a sandboxed `srcdoc` frame reads 0 before one), and a
`ResizeObserver` on the body and the root reports every change after it. A new value is posted
twice: at once, and again from a re-measure two frames later, so a height that holds arrives as
two matching reports.

It is stage-authored like every other field, so the parent (`handleStageHeight` and
`applyStageHeight`, `src/ui.mjs`) drops a non-finite or non-positive value and caps the rest at
`STAGE_TRAVEL_CAP` (30,000) before applying its own rules (ADR 119). They apply to every stage in a
page's flow: top level, in a compare side, in a question's context and in a variant option. Two
stages have a box no report moves: a page board's, which is the window (ADR 33), and one in a
question's pane, which is the pane: it scrolls inside, with no fold and no bar (ADR 174).

- **Placeholder.** Until its first report a stage holds 320px (`STAGE_HEIGHT_FLOOR`, the
  `.html-stage` starting height). A board opened in a background tab gets no report until the
  tab is shown.
- **Fit.** The box is the report plus the frame's 2px border, never under 120px
  (`STAGE_HEIGHT_MIN`). A box under 320 is believed only on two matching reports in a row: a
  single sliver, measured before a mock that lays out from the viewport has built itself, holds
  the box where it stood.
- **Fold.** Past 600px (`STAGE_HEIGHT_CAP`) the box stays at 600, the mock scrolls inside its
  frame, and the block carries `.stage-folded`, which shows the Show full height bar. It unfolds
  only once the content falls 32px (`STAGE_FOLD_SLACK`) under the cap, so a mock breathing
  around 600 does not flicker the bar. A variant option's stage clips at 600 instead and never
  shows the bar: a click on its card picks it (ADR 22).
- **Open.** Show full height sets `.stage-opened` and a one-time snapshot of the report, capped
  at 30,000, which later reports never move: a mock sized in viewport units grows with its own
  frame and would otherwise never stop. Show less folds it back to 600 and the latest report
  applies again. A stage the server renders opened (one holding a stored comment, so its pins
  are never under a fold) takes its first report past the cap as that snapshot; a first report
  under the cap drops the mark and the stage fits.
- **Pace.** At most one applied height per animation frame, however many reports arrive.
  Growth applies at once; a shrink waits until the smaller box has held for 300ms
  (`STAGE_SETTLE_MS`), and any growth in between cancels it.
- **Named round.** A stage of a named round takes its report whole: no fold, no 600px cap, no 120px
  floor and no border, so the page reads as one. The 30,000px bound on every report is the only limit,
  and the viewer's rule below for a mock sized in viewport units holds here too.
- **Viewer.** A strip's screen in the viewer never folds and fits up to 30,000. After each growth
  the board asks the stage for its height until it answers from the new box (a new `view`). That
  first answer, when it grew by exactly what `view` grew by, is a mock sized in viewport units
  answering its own box: it and every repeat of it are held until the box moves. Any other report
  applies.

What the cap hides on a variant option is not lost: the same reported height is what tells the
parent the stage has somewhere to scroll, which is what `scrollBy` below forwards a wheel notch
for.

No stage reports a width: a frame is as wide as the box it sits in. The board's shell runs as
wide as the window, up to 2560px (`.board-shell`, `src/styles.mjs`), and from a 1440px window
every card under its header sits in one 1100px column centred in the room the outline leaves, plain
page either side of it (ADR 138); below 1440px every card takes the shell's width. A top-level stage,
diagram or compare spans its card less the card's padding, and so does a stage in the context of a
question in a page's flow, since a question carrying one lays out in one column (ADR 26). A question on
a page of its own keeps none of this: its pictures fill the pane beside it ("A round that asks"
below). From 1440px a question's
options take the card's left half, never under 523px, with its note and Defer row under them at
that width, and a diagram or compare in its context panel gets the right half. A compare side gets
half; an `html` variant option takes a whole row, other variant kinds share one. Below a 1440px
window prose does not widen with the card: a line set straight in a block keeps the 1022px the old
1120px column gave it (a line in the options, the context panel or a compare side still widens
with its box). From 1440px prose carries no cap and runs its card's width, long open text flowing
into two columns. An option's `preview` image or code is not prose: its card keeps the old
column's width, so a preview is never drawn narrower than it was.
A page board's stage fills the window, as before (ADR 33).

`scroll` exists because ADR 40's page-board header condenses on the reader's scroll, but on a page
board the document itself never scrolls — the artifact scrolls inside the opaque-origin frame — so
the parent cannot observe it short of being told.

### Parent → stage

| type | payload | meaning |
| --- | --- | --- |
| `mode` | `{ commentMode, shared, sentRefs?, sentTimes?, sentNodes?, headings?, theme? }` | comment mode on/off. The stage keeps its own flag, read by the same `if (!commentMode) return;` guards the old in-parent listeners used. `sentRefs` lists the block's untimed `dom` refs already sent; `sentTimes` lists each video second already sent as `{ ref, time }`. `sentNodes` lists what of a drawn graph is already sent as `{ ref, text }`, `text` the words of a node and `''` for the whole graph: every node shares its graph's `ref`, which is therefore in no `sentRefs`, and the graph's other nodes stay open. `headings` lists the words of the headings of the frame's own page as stored, by which it says where a part stands. `theme` is the board's theme resolved to `light` or `dark` (System included); see below |
| `locate` | `{ requestId, refs, nodes }` | asks for the current `{left, top, width, height}` of every ref, and in `nodes`, a list of `{ ref, text }` or `null`, of the node saying `text` in the graph at `ref`, which has no path of its own |
| `around` | `{ requestId, ref }` | the comment box's Bigger part: "which part is round this one". One ask is out per frame, a later one taking its place |
| `band` | `{ top, bottom }` | the board's own chrome band, right now (ADR 59) |
| `scroll` | `{ top }` | "put yourself at this offset" |
| `scrollBy` | `{ delta }` | "move yourself this many pixels" — one forwarded wheel notch |
| `height` | — | "report your height now". Sent by a question round's Download round to each stage of the round that has reported none, or none since its pictures loaded, until it has or 5 seconds pass: a frame the window does not show is given no animation frame, so its first report has not left. Sent too after a strip viewer's screen grows, until it answers from its new box |
| `picture` | `{ ref, ring, id }` | "bring the element at this path under your top", a figure, a part or what a comment is on: opens what it is folded into, a closed row and a tab with the rest, scrolls every box round it as an in-page anchor does, and answers with that anchor's `link`, carrying the same `id`, by which the board scrolls the rest. `ring: true` rings it for a moment. Sent again as things above it settle, without the ring |
| `fit` | `{ whole }` | `true` while the board draws the stage whole: a strip's screen in the viewer, or a stage whose box shows all of its latest report, fitted or opened, the phone's stacked screens among them. The stage then raises no vertical scrollbar of its own (a classic one raised while its box was short stays up after the box grows and narrows a picture scaled to the frame's width). `false` once it folds, is clipped at the cap or outgrows the box it opened to, when it puts the mock's own back. Sent each time the answer changes; a page board's stage is never sent it |
| `diagrams` | `{ requestId, svgs }` | response to `mermaid`: one entry per requested source, in the same order — the rendered SVG as a string, or `null` for one the board could not draw |
| `kit` | `{ faces }` | Inter, as the board's own `@font-face` rules, sent to a named round's stage when it announces itself: a sealed frame loads no font, and one message per frame is lighter than a copy in every `srcdoc` |
| `full` | `{ on }` | "you are the picture at full size", or no longer. While it is on, and the page has two parts or more, the stage keeps up and down from scrolling it, since the board answers them with `part` |
| `part` | `{ of, at, now? }` | "scroll to this part", at once with `now` (full size was left on the way there): the place `at` in the last report's `parts` or `headings`, `of` saying which. The stage scrolls whatever box of its own holds it, an inner pane included, and never the board |
| `show` | `{ step, hood }` | "show this one step alone", or the whole page again at `step: null` (below) |

`scroll` and `height` are the two bidirectional types on this channel: inbound, `height` asks for
the report the stage otherwise sends unasked. Inbound `scroll` is sent only as a reset,
`top: 0`, by the board's back-to-top control, since the parent cannot scroll a cross-origin
document itself. Both directions aim at whichever element most recently identified itself as the
scroller, never at the document by assumption.

`scrollBy` exists because a variant option's card is the one surface where the reviewer's own
wheel can never reach the mock: the frame is `pointer-events: none` inside a `.choice-variant`
card, so the gesture lands on the card in the parent document, which cannot scroll an
opaque-origin document either. The parent forwards the notch instead — sent only while the stage
reported a `height` past `STAGE_HEIGHT_CAP` (i.e. the cap is genuinely hiding something) and only
until its own last reported `top` reaches that end, so the notch chains back to the page at the
mock's top and bottom rather than trapping the reader in the card. Relative, not absolute: the
parent knows how far the reviewer turned, never where the stage currently is. It is a pixel
delta whichever unit the wheel reported, and it applies `behavior: 'auto'` — one notch is
already the reader's granularity.

Forwarding a notch is not a hole in the rule above it: no pointer event reaches the stage, so
this adds no path from a stage to its own selection. A card's stage becomes live at full size,
opened by its Pull-out (ADR 120). In a question's pane an option's stage is live where it stands,
with no card round it to pick (ADR 174).

The hover stylesheet is injected lazily, the first time `commentMode` turns true. A read-only
archive never sends `commentMode: true` (`setCommentMode` refuses to enable comment mode when
`readonly`), so an archived stage's document never gains one.

**The theme a stage is told.** `mode` goes to a stage when it announces `ready` and again on
every theme change, an OS flip under System included, and `theme` is all the stage learns of the
board's theme: it sets `data-theme` on its own root and nothing else, and any value but `light`
or `dark` leaves the attribute as it was. A template that conditions its colors on `data-theme`
follows the board that way, in a read-only archive too.

The stage's `color-scheme` is not the board's to set. The artboard behind a stage (`--stage-bg`)
is a light neutral in both palettes, `#c3c6cd` dark and `#e6e8ee` light, and its frame
(`.html-stage`) declares `color-scheme: light`, so a mock that sets no color
draws the browser's light-scheme defaults on it whatever the board's theme. Measured in Chrome on
the dark artboard: black text 12.28:1, the `#0000ee` link blue 5.50:1, a text input 21:1 on its
own white field, a button 18.26:1 on its own face. The frame's declaration and the document's
scheme have to agree for the artboard to show at all: where they differ the browser paints the
frame an opaque canvas of the document's scheme. So:

- A frame left on the dark page's scheme with its document stamped dark as well draws white
  default ink on the light artboard (1.71:1), and with its document left light draws an opaque
  white canvas in place of the artboard.
- A mock that declares `color-scheme: dark` on its own root, for a dark palette it paints under
  `[data-theme="dark"]`, gets dark form controls and scrollbars, and the browser's dark canvas
  wherever it paints no background.
- `prefers-color-scheme` inside a stage follows the frame's declaration, so it reads light
  whatever the board's theme or the OS.

`band` exists because the parent's header, the dock
and the comment rail float **over** the frame rather
than pushing it down, so an artifact that pads nothing loses its own opening under them. No fixed
number is baked in on either side — the header's real height moves with the title's wrap and the
viewport width — so the parent measures its live chrome (`reportStageBand`) and the stage tops its
own `body` padding up to at least that much, rather than overwriting padding the artifact already
had. Parent to stage only: reserving space for the board's chrome is the board's decision, never a
negotiation.

`locate` and `band` are both sent once a stage announces `ready`, and again whenever the parent's
own refresh runs (resize, a comment queued, a submit landing, a round flip). `locate` alone
additionally rides each `scroll` report from a stage that has pins to follow -- `band` is a fact
about the board's own chrome, which a stage's scroll changes nothing about -- and every applied
`height` and fold toggle, two animation frames after the new box is written, at most one ask per
frame: a mock lays out against its own frame, so a new box moves a centred or bottom-docked
element with no scroll or resize to re-ask on. While a comment box is open on a part, the board asks
for that part alone as well, on each `scroll`, `height`, `parts` and `opened` from its frame.

`kit` and `show` reach a stage given the kit alone (see "The page kit"); any other stage has no kit to
hear them.

`show` puts one Show step alone on the frame, centred and at Show's type size, and `step: null` puts
the page back. `step` is an index into the `steps` list of the stage's last `parts` report, and
`hood` whether what a `data-hood` element inside the step holds is drawn. A step in a `data-own`
element is never shown, and `data-own` elements inside a shown one are left out. Which steps to walk,
those `own` or `hood` marks leave out included, is the board's choice, and so is the frame's size: a
shown step fills whatever height the frame is given and scrolls inside it when it needs more. While a
step is shown the stage sends no `parts` and no `height`, so the board keeps those of the whole page.

### Links inside a stage

A stage is a `srcdoc` frame, so every relative href in it, an in-page `#anchor` included,
resolves against the **board page's own address**. A click's default action is therefore a
navigation of the frame to `/b/<id>#s1`, which the page CSP (`default-src 'none'`, no
`frame-src`, inherited through `srcdoc`) refuses: Chrome paints its blocked page over the
artifact. So the stage script owns the click and cancels that default for every `<a href>`,
whichever mode is on, and decides what happens instead (ADR 113):

- **Comment mode on**: the click mints a comment anchor exactly as any other click does, and
  nothing else: it neither scrolls nor opens.
- **`href="#id"`, a frame that can scroll to it**: the stage scrolls the boxes inside the frame
  that can move the target (`frameScrollBoxes`: each ancestor of the target that is a scroll
  box holding more than it shows, innermost first, then the frame's own viewport when the
  document overflows it), each with its own `scrollTo`, so an artifact whose scrolling element
  is an inner pane (an app-shell layout, where the document itself never scrolls) works too.
  Each box puts the target the last `band` the parent reported below its visible top, so the
  target lands **below** the board's floating header rather than under it. Never
  `scrollIntoView`: Chrome carries a frame's scroll-into-view on into the board, through the
  opaque-origin boundary, and the board would scroll as well, leaving the target under its
  header. Then the stage posts `link` with `top`, where the target now sits in its own
  viewport, and `scrolled: true`. Off a page board no `band` is sent, so that is the frame's own
  top, and the reader may have scrolled the frame's top above the window or under the sticky
  header, which the stage cannot see. Nor can it see the window's bottom edge: a frame that runs
  out of scroll before the target reaches its top (a target near the document's end) leaves the
  target lower in the frame, which may be below the window. The board can see both. It leaves
  its window still when the target landed in the visible band, from `--head-clear` under the
  window's top to the same clearance above its bottom (room for the target's first lines above
  the sticky send bar), and otherwise moves once, bringing the target to `--head-clear` under
  the top. A fragment naming nothing scrolls nothing and posts nothing; the click is cancelled
  either way.
- **`href="#id"`, a frame with nothing to scroll**: a stage that fits its content, or one
  opened by Show full height, shows its whole document, so only the board scrolling can bring
  the target into view (ADR 119). The stage decides which case it is in from its own geometry
  (`frameScrollBoxes` finds no box), and here posts `link` with `top`, the target's top in its
  own viewport, and does not scroll itself, so no second scroll races the board's.
- **`http:`/`https:`**: posted as `link` above, read off the raw `href` attribute rather than
  the resolved `.href` property. Resolved, `#s1` reads as an ordinary http address (the base
  URL is the board's), and the in-page case would post the board's own URL.
- **Anything else** (`javascript:`, `file:`, `data:`, a relative path, a protocol-relative
  `//host/x`) is dropped in silence. Nothing is opened and nothing is navigated.

The parent's half is `handleStageLink` (`src/ui.mjs`), which **opens the address at once**, in a
new tab. It is a trust boundary like every other handler here:

- `url` must be a string of at most 4096 characters and must **parse** (`new URL`) to an
  `http:`/`https:` address. The parsed `href` is what opens. Anything else opens nothing and
  changes nothing on the page at all.
- `window.open(href, '_blank', 'noopener')`: a new tab, and no `window.opener` back into a board
  page holding every answer on it. Such an open hands back `null` by definition, and nothing
  reads it.
- No address is shown and nothing is confirmed first: the reviewer's click inside the frame is
  the gesture, and Chrome's own hover bubble already names the target. That click also gives the
  ancestor document its user activation, which is what keeps the open out of the popup blocker.
  The callback token is a fixed literal, so a stage's own script can post a `link` with no
  reviewer gesture behind it: it opens nothing unless the page's focus is in that very frame. A frame
  that takes the focus by its own script, within the seconds a press on the board lends, can open one tab.
  `SECURITY.md`, "The one outbound path a stage has", carries the risk this accepts.

A `link` with no `url` goes to `handleStageAnchor` instead, which scrolls the board and opens
nothing. `top` must be a finite number, and is clamped to the frame's own box, so a stage can
only bring a point inside itself to the top of the window, never send the board elsewhere.
`scrolled` must be absent or exactly `true`; anything else moves nothing. The board scrolls
smoothly until that point sits `--head-clear` (88px by default) under the window's top, the
clearance every other scroll-to on the page uses, its offset rounded down so the point never
lands a fraction under the header. With `scrolled: true` it does so only when the point sits
outside the visible band: above `--head-clear`, or lower than `--head-clear` above the window's
bottom edge (`window.innerHeight - --head-clear`, which covers a point past that edge too).
Inside the band the board stays still, so the frame's move and the board's add up to one and
neither box scrolls twice. A page board's stage is never acted on: it fills the window, and the
page under it does not scroll.

Stage to parent only: what a board does with an address is the board's decision, and a stage is
never told the outcome.

### `mermaid`/`diagrams`: the board draws a stage's diagrams

A stage runs at an opaque origin, and Chrome refuses a `file:` subresource to such a
context at the local-resource level, whatever the CSP says. So a diagram-bearing stage
gets two things prepended to its `srcdoc` (`src/render.mjs`): the engine's bare sibling
filename, which loads for real on the SERVED surface before any of the stage's own
scripts run, and an inline prelude that shape-checks `window.mermaid` and — when the tag
did not deliver, i.e. every `file://` archive — installs a facade with the same API
surface (`initialize`, `run`, `init`, `render`, `startOnLoad`/`contentLoaded`). The facade
renders by sending `mermaid` here and swapping the returned SVG in **only on success**: a
figure whose render failed keeps its own raw source, never a blank box, and releases its
`data-processed` claim so a later pass may try again. An artifact's own loader
(`if (!window.mermaid) …`) therefore short-circuits on either surface and its CDN
fallback never starts.

`mermaid` is the one type on this channel that is **retried rather than fired once**, and it
has to be. The parent's listener belongs to its deferred `ui-<hash>.js`, which cannot run
until the whole board page has parsed; a stage's own scripts run as soon as its frame exists.
Nothing orders those two, so a single send is lost outright whenever the stage wins, and the
figure stays on raw source for the rest of the page's life — measured as an intermittent
archive failure in real Chrome, and reproducible on demand by removing the resend
(`test/browser-check-mermaid-stage.mjs`). The facade repeats every request on a 150ms interval
for at most twelve seconds; giving up releases each figure's `data-processed` claim so it
reads as its own raw source. A resend carries the **same `requestId`**, and the parent **drops
a `requestId` already in flight for that frame** — never queueing it twice (which would draw
the same figure twice) and never answering it twice (a refusal racing the real reply would
latch failure onto a figure about to be drawn). The id is released once its answer is posted.

The same race exists for everything else a stage says on its own. `ready` is repeated until the
first `mode` answers it, and that answer has the stage say its height, its parts and an open modal
again (`test/browser-check-download.mjs`, the board's script held back).

The parent side is a trust boundary, and every rule below is load-bearing:

- `requestId` is a non-empty string of at most 64 characters; `sources` is an array of 1
  to 32 strings of at most 50000 characters each. A batch outside those bounds is
  ignored in silence; a single source outside them is answered `null` in place, so the
  reply's indices always line up with the request's.
- `config` is forwarded through an **allowlist** (`theme` from mermaid's own theme names,
  `themeVariables` as short scalars under plain identifiers — `MERMAID_STAGE_CONFIG_KEYS`,
  exactly those two) and nothing else. A top-level `fontFamily`/`fontSize` is dropped; a
  template that wants them sets them inside `themeVariables`, where mermaid reads them
  anyway. `securityLevel` is not on the list and must never be: it is what keeps
  mermaid's own sanitizer on. `startOnLoad` is fixed by the parent.
- The engine is re-initialized for every batch, and `initialize()` resets mermaid's site
  config from its own defaults, so a stage's palette cannot bleed into the next
  board-level render.
- The reply goes to the frame re-derived from `event.source`, never to anything the
  message claims about itself, and it always goes: an unanswered stage would leave its
  figures claimed and waiting forever.

`GET /b/mermaid-<hash>.js` is the one credential-less read the daemon allows, because the
stage that fetches it structurally holds no credential; see `src/server.mjs`'s
`isOpenRoute` for the argument and `SECURITY.md` for the isolation model it sits inside.

### There is no `select` message, deliberately

No message on this channel selects an option: a `select`-shaped message from a live,
correctly-addressed stage is inert because no handler is left to act on it. In a page's flow an `html`
option's frame renders `pointer-events: none` inside its `.choice-variant` card, so a real click over
the visible mock lands on the card in the parent document instead; in a question's pane and at full
size the frame is live, and only the board's own button picks. Why the message was deleted rather
than guarded: `ADR.md` entry 78.

### Origin validation

An opaque-origin `srcdoc` frame has no real origin, so the usual same-origin comparison is
meaningless here. Each side validates something else:

- **Parent reading a stage message** checks `event.origin === 'null'` — the HTML standard
  serializes an opaque origin in a `postMessage` event as that literal four-character string,
  always, whatever URL or port the parent page is served from. Any message carrying a real origin
  (an extension, devtools, a same-origin script in the same tab) is rejected before any shape check
  runs. Necessary but not sufficient: it does not say *which* stage.
- **Parent identity check**: `event.source` must equal the `contentWindow` of a currently-mounted
  `.html-stage` frame, re-derived by walking the live DOM at receive time rather than trusting an
  id the message claims. The browser stamps `event.source` from the calling script's actual global
  object, so no page script can forge it, and it is never read off the attacker-controlled
  `event.data`.
- **Stage reading a parent message** checks `event.source === window.parent`. The stage cannot know
  the parent's real origin in advance (any port, or `file://`), and no script in any window can
  make `event.source` equal a different window's `window.parent`, so identity alone is sufficient
  here.

### Shape validation

The stage document is attacker-controlled, so the parent assumes the mock's own script sends it
hostile messages on the same channel the agent uses.

Every handler on both sides checks every field's type before using it — `typeof x === 'string'`,
`Array.isArray`, `Number.isFinite` — and drops what does not match rather than throwing or
coercing. The parent never evaluates, renders as HTML, or otherwise trusts a string from the
stage: a hint is composed via the same `buildHint`/`composeHint` every other click uses (never
`innerHTML`), and every anchor field reaches the comment form through
`setAttribute`/`textContent`, never string-concatenated into markup.

**What a frame's message can do to a comment.** The mock's script can send any `click` or `around` it
likes, at any time, so (ADR 186):

- A `click` can open the comment box on a part of its own mock, while comment mode is on, the round
  takes comments and is not sent, and some of the mock is in view. Any other is ignored: one from a
  strip's other screen, say, or from a mock scrolled away. A box that holds text or a picture, one
  still loading included, stays as it is, on what it is about.
- It never takes the focus from a field on the page: a press gives its frame the focus, so while a field
  has it the box opens and leaves it there. It closes the empty box of another block only when its frame
  has the focus. `typing: true` can only keep the focus out of the box.
- An `around` is taken only when its `requestId` is that of the ask out on that very frame, and
  only for the whole mock or an element the asked one stands in, its `ref` a prefix of the asked
  one. Anything else is dropped and the ask stays out.
- Neither can change written text, add, choose, change or delete a queued comment, pick an answer, or
  place anything outside its own mock: whatever rect a frame claims, the outline round the part is cut
  at the mock's edge, and the box stands at what is seen of that mock, inside the window.
- `ref` is digits and dots, 1024 characters at most, and each rect finite with no size under zero, or it
  is no rect.

`parts` carries no text. The page's copy of the board holds what each stage names, by block id, in `marks`
beside its `blocks`: `{ parts, steps, figures, graphs, headings? }`, a part or step
`{ name, own, hood }`, a figure or graph `{ ref, name }`, read from the stored html by `stageMarks` (`src/stage-marks.mjs`), the reader the
store's summaries use too. The board joins the positions to those names by place
(`joinStageMarks`), and drops the whole message when either list is not exactly as long as the stored
one, a number is not finite or a height is under zero. `headings` is there for a stage with any, each
`{ name, words }`: its text, which full size lists where the stage names no part, and its words as the section a comment
is named by. The positions of the headings are joined the same way, and a list that does not match, as when the page's
script adds a heading, is dropped alone. The joined lists, each mark
`{ name, own, hood, top, height }`, stand on the frame as `__cbStageParts` and go out as a
`cb-stage-parts` event on the window. `key` is taken only when it is one of the six and the frame that
sent it is the one holding the page's focus, and goes out as `cb-stage-key`. Show, while it is open,
moves by those keys and tells a stage that reports its parts afresh its step again; nothing else is
done with either, so neither can pick, send, leave the page or hand over text. Full size, while it is
open, lists those parts and moves by those keys, `Escape` closing it.

Checked by `test/check-kit.mjs`, `test/check-stage-isolation.mjs` and `test/check-click.mjs`'s malformed and
hostile-message cases. `test/dom-stand-in.mjs`'s `StandInWindow` models a stage's `window.parent`
as an object exposing only `postMessage`, never `.document`, for the same reason.

## The page kit

A go page and a landing are drawn as one page: their round is **named** (`round.page` is `go` or
`landing`), so its blocks stand on the board's own background with no card, frame or fold, and
each of its top-level `html` blocks is given the kit, and so is each picture of its `strip` drawn
with the kit's `shot` ("A picture", below). `src/kit.mjs` holds the kit: its colours
(light, dark and the dark band), type, marks, copy buttons and graph style. A builder sends plain
HTML with the class names below, **no style and no script**, so a change to `src/kit.mjs` changes
every named page. A round only read as a go page or a landing, from its question or its title,
gets none of this and keeps the look it was posted in.

The kit reaches a stage as a leading `<style>` in its `srcdoc` and a part of the stage's own script
(`buildStageSrcdoc`, `src/render.mjs`); Inter follows by message (`kit`, below). Beside the stages a
named round may hold a `strip`, questions and a `markdown` block for the fold; a block that is not a
stage is a part of the page under its own `title`, and a Show step unless it is a question or `markdown`. An `html` block's `title` is not
drawn: it names the frame for a screen reader.

What the kit adds to a page never moves a comment. It adds copy buttons and drawn graphs, each last
inside its own `<pre>`, and a box round the lines of a code block and a row of tabs first in its
`tabs` element, which a comment's path is read and followed as if they were not there. A click on what it adds is a comment on the element of the
page's own that holds it. A comment anywhere on a graph is anchored to the whole graph, and reads
`<the graph's name>: <the text of the node that was clicked>`, or the name alone off every node, never
the graph's source, with its section after either ("Answers, comments, anchors"); a diagram in any
other mock reads the same.

### The five attributes

| attribute | on | meaning |
| --- | --- | --- |
| `data-part="<name>"` | a section | a part the outline lists and scrolls to |
| `data-bit="<name>"` | an element in a part, or the part itself | one Show step |
| `data-own` | any element | between the agent and the person deciding: Show leaves it out, a whole part or one mark inside a step |
| `data-hood` | any element | how it is built: Show adds it with the T key |
| `data-tab="<name>"` | a `<section>` straight inside `tabs` | one of the parts shown one at a time, and its tab's name |

A name is at most 120 characters, and an element with an empty one is not listed. Steps do not nest.
A `data-tab` name is drawn whole.

### The classes

Every sample is whole: copy it and change the words. A page is a run of `<header>` and `<section>`
elements at the top level, each with `data-part`.

**The top.** `kind` draws the page's own mark, the go page's blue flag or the landing's violet merge
mark, whichever the round was named. `lead` is the one lead sentence. Beside them stands `turn` (a go
page) or `verdicts` (a landing), or nothing.

```html
<header class="hero" data-part="Top" data-bit="The idea">
  <div>
    <p class="kind">Go page</p>
    <h1>A lost book no longer blocks the shelf</h1>
    <p class="lead">Today one lost book can hold a whole shelf for days.</p>
  </div>
  <div class="turn">
    <div class="today"><small>Today</small><b>The shelf is locked</b><p>Two things are in the way:</p>
      <ul class="chips"><li>a lost atlas</li><li>a torn map</li></ul></div>
    <div class="after"><small>After this</small><b>The shelf opens</b><p>One is set aside:</p>
      <ul class="chips"><li>a torn map</li><li class="off">a lost atlas</li></ul></div>
  </div>
</header>
```

`off` strikes a chip through. A landing says which brief it is in a `small`, and its verdicts are
`mine` (only the reader can clear it, so `data-own`), `good`, `warn` and `bad`.

```html
<header class="hero" data-part="Top" data-bit="The result">
  <div><p class="kind">Landing <small>second brief</small></p><h1>…</h1><p class="lead">…</p></div>
  <ul class="verdicts">
    <li class="mine" data-own><b>1 thing only you can clear</b><p>The release, right below</p></li>
    <li class="good"><b>All 3 examples shown</b><p>On a copy of every shelf</p></li>
    <li class="warn"><b>1 thing changed</b><p>Since you said go</p></li>
    <li class="bad"><b>1 check is red, not because of this</b><p>Another change fails the same way.</p></li>
  </ul>
</header>
```

**The story.** Two columns, side by side on a wide page. `decided` numbers itself.

```html
<section class="story" data-part="What happens today">
  <div data-bit="What happens today"><h2>What happens today</h2><p>On Monday Bo reports a lost atlas.</p></div>
  <div data-bit="What we decided"><h2>What we decided</h2>
    <ol class="decided"><li>A lost book is set aside.</li>
      <li>A torn one stays. <em class="tag" data-own>Against the recommendation</em></li></ol></div>
</section>
```

**A part** is any other section: `<section class="part" data-part="…">`, holding one or more
`data-bit` elements that each open on an `<h2>`. `sub` is the quiet line under a heading. Parts that
follow one another belong in one `html` block: the kit closes the space between two only inside one.

**Words nobody sees** go in a `spoken` span: a screen reader says them, and a comment on the element
is named by them, so a line can carry what it answers without drawing it. Put it first, with the
space after it inside.

```html
<ul class="picks">
  <li><span class="spoken">Settled B2, ask 14: </span>A set-aside book is listed under its shelf.</li>
</ul>
```

**Examples.** `cards` numbers itself. `result` carries the verdict dot: `good`, `warn`, `bad`, or none
of them for one not shown. `proof` is what a run printed, `<b>` for what happened and `<i>` for what
was not seen.

```html
<ol class="cards">
  <li><h3>Ana lends from the shelf</h3><p class="result good">It works.</p>
    <p class="proof"><b>set aside</b> a lost atlas<br><i>not seen</i> Bo's name</p></li>
</ol>
```

**Short lists**, three to a row: what it does not do, what was turned down, how we'll know.

```html
<ul class="picks">
  <li>A torn book waits for someone to mend it. <em class="tag">Accepted risk</em></li>
  <li><h3>Set aside, not delete</h3><p><em>Turned down:</em> deleting it.</p></li>
</ul>
```

`tag` is a small label, also as `tag good`, `tag warn`, `tag bad` and `tag k` (the page's colour); an
`<em class="tag">` in `picks` or `decided` is amber.

**What only the reader can clear**, in amber. The `<em>` says whether this Merge clears it.

```html
<section class="part" data-part="Only you can clear" data-own>
  <div class="own" data-bit="Only you can clear"><h2>What only you can clear</h2>
    <ul><li><b>The release to every branch library</b><p>Your Merge does not start it.</p><em>Its own yes</em></li></ul></div>
</section>
```

**Differences.** `sum` is the sentence over them all; each line opens to what was agreed and what was
built, side by side.

```html
<p class="sum">One small thing: a rare book we can't place.</p>
<div class="diffs">
  <details><summary>A book with no label stays, so someone has to look at it.</summary>
    <div class="sides"><p><small>You agreed</small>Every lost book is set aside.</p>
      <p><small>What you got</small>One without a label stays.</p></div></details>
</div>
```

**Under the hood** is the dark band. `head` sets its heading beside the `key`, whose marks are `new`,
`changed`, `removed`, `stop` and, with no class, as today. `removed` is what goes away, a dashed red
outline on a node, a part and the key alike; `stop` is where the work refuses. An `<h3>` that opens a step is the step's heading.

```html
<section class="hood" data-part="Under the hood" data-hood>
  <div data-bit="How it works">
    <div class="head"><div><h2>Under the hood</h2><p class="sub">One paragraph.</p></div>
      <ul class="key"><li class="new">New</li><li class="changed">Changed</li><li class="removed">Removed</li><li>As today</li></ul></div>
    <figure class="graph" aria-label="How a loan works. The check reads the shelf first.">
      <pre class="mermaid">flowchart LR
  ask[Ana asks] --> read[Read the shelf]:::changed
  read -->|lost| aside[Set aside]:::new
  read -->|can't tell| stop[Refuse]:::stop
  stop --> hold[Lock the shelf]:::removed</pre></figure>
    <ol class="points"><li><b>The check</b> runs before every loan.</li></ol>
  </div>
  <div data-bit="What we change"><h3>What we change</h3> … </div>
</section>
```

**A graph** is a mermaid source in a `<pre class="mermaid">` inside `<figure class="graph">`. The
figure **must carry an `aria-label`**: up to its first full stop that is the graph's name in the
outline, in the list of pictures and on a comment, and a figure without one is listed in neither and
named Graph on a comment. The rest describes
the graph to someone who cannot see it. A node takes `:::new`, `:::changed`, `:::removed` or `:::stop`; no
`classDef` and no `style`. Escape `&` and `<` in the source as in any HTML. Whatever direction a
`flowchart` names, it draws left to right from 720px of page width and top to bottom under it, its
text never under 12px. One with no room across at full size is laid out again with narrower labels
and gaps and shrunk to 12px at most, which takes 7 or 8 steps across a 1000px page; a longer one
turns top to bottom, and only then does the picture scroll. Any other mermaid drawing keeps its own
layout, shrinks to 12px and then scrolls. A source that cannot be drawn is shown as text, with a copy
button.

**What changes, per repo.** `new`, `changed` and `removed` carry their marks; a part the check found
otherwise adds a tag.

```html
<div class="repos">
  <div><h4>shelf-service</h4><p>Keeps the shelves</p>
    <ul class="changes"><li class="new"><b>A set-aside list</b> (<code>aside.json</code>)</li>
      <li class="changed"><b>The loan rule</b> <em class="tag warn">Built differently</em></li>
      <li class="removed"><b>The shelf lock</b></li></ul></div>
</div>
```

**Pull requests.** The bar is a `<progress>` whose `value` is the share that is not tests, in percent.
The second column, a code box or a graph, may be left out.

```html
<div class="prs"><article class="pr">
  <div><p class="from"><a href="https://…">shelf-service #12</a> Keeps the shelves</p>
    <h4>A lost book is set aside, not deleted</h4>
    <p class="size"><progress max="100" value="29"></progress> 364 new lines in 13 files, 71% of them tests</p>
    <ul class="changes"><li class="new"><b>A set-aside list</b></li></ul></div>
  <pre>shelf check
<ins>+ set aside</ins>  <small># new</small>
<del>- refuse</del></pre>
</article></div>
```

**A code box or a command** is a `<pre>`, with or without a `<code>` inside; `<ins>`, `<del>` and
`<small>` colour an added line, a removed one and a remark. Each line stays one line, so columns keep;
the box scrolls sideways to what is longer than it is wide, fading at the edge more lies beyond as a
graph does, and a file prints it wrapped. The kit puts a copy button in its corner,
which copies the box's exact text inside the frame, on a served page and in a saved one: no message
carries it.

**Steps and what is left to do.** `you` marks the reader's own step; any other is an agent's.

```html
<ol class="steps"><li class="you"><small>You</small><b>Merge the service</b><p>Changes nothing yet</p></li>
  <li><small>Agent</small><b>Watch the first one</b></li></ol>

<ol class="todo"><li><div><h3>Run the check once</h3><p>As the owner.</p></div><pre>shelf check --all</pre></li>
  <li><div><h3>Approve it</h3></div><a class="btn" href="https://…">Open the approval</a></li></ol>
```

**Folds.** Free text in a fold sits in `text`, where `<p>`, lists, headings and tables read as prose; a
wide `<table>` goes in a `<div class="scroll">`.

```html
<div class="folds"><details class="fold"><summary>The checklist <small>14 lines</small></summary>
  <div class="text"><ul><li>…</li></ul></div></details></div>
```

**Closed rows** hold what a page has but does not open on: on a landing, what stands under its merge
question. `rows` is the run of them, `row` one: a chevron, its heading, and at the right edge the
`<small>` that says how much is in it. `row hood` is the dark band as a row. A row is closed as sent;
`open` on it opens it. A press on its heading in comment mode opens it too and comments on nothing. An `<h2>` may stand first in `rows`, over the run. Rows in blocks that follow
one another after a question stand as close as inside one block.

```html
<div class="rows">
  <details class="row" data-part="What you will see"><summary>What you will see working <small>4 of 4 shown</small></summary>
    <div data-bit="What you will see">…</div></details>
  <details class="row hood" data-part="Under the hood" data-hood><summary>Under the hood <small>3 pull requests</small></summary>
    <div class="tabs">
      <section data-tab="How it flows"><div data-bit="How it works">…</div></section>
      <section data-tab="What changes"><div data-bit="What we change">…</div></section>
    </div></details>
</div>
```

**Tabs.** `tabs` shows its `data-tab` sections one at a time under a row of buttons the kit draws from
their names; two sections at least, and nothing else inside it. The left and right arrow keys, Home and End
turn them. Where no script runs, in a saved file, the sections stand one under another, each under its name.

Whatever points into a closed row or a tab not picked opens it and then goes there: a part in the
outline, a picture's name or address, an in-page link, and a press on a comment's name in the list
under its stage. A pin on something closed stands on the row or the tab
that holds it. What the reader opened stays open through a push that leaves the page as it was; one that
changes the page brings it as it was sent. A graph is drawn once it has a width.

A landing's `strip` that stands after its merge question (`action: 'merge'`) is drawn as a closed row
too, with its title and its number of screens; nothing in what is posted or stored says so. One before
the question is drawn as the viewer it is, and so is any on a go page.

**A picture** is a strip's screen: a `<figure class="shot">` in the shot's own `html` block. It stands on
the page with one hairline round it, its words above it and a remark under it. `box` marks a place in
it and `pointer right` or `pointer left` points at one too small for a box, each placed in percent of
the picture by its `style`, the one use a page has for that attribute. `shot changed` outlines the
whole picture. Every part but the picture may be left out, a `<video>` may stand for the `<img>`, and
several figures in one block stand under each other.

```html
<figure class="shot changed">
  <figcaption><span class="tag k">Changed</span><b>After</b><span>The shelf, open</span></figcaption>
  <div class="frame"><img src="data:image/png;base64,…" alt="The shelf" width="1288" height="800">
    <span class="box" style="left:12%;top:6%;width:50%;height:33%"></span>
    <span class="pointer right" style="left:45%;top:41%;width:3%"></span></div>
  <p class="note">Taken on a copy of the shelf.</p>
</figure>
```

A strip's screen without such a figure is a page with a look of its own, on its own ground, as it is in
any other round: one posted before the kit had a picture still draws as it was posted.

### Show

The header over a named round has the board's title and its buttons alone: the board and thread ids, the
round's number and title, and Download round stand in the corner menu, which such a round has at every
width.

A named round with a step to show has a **Show** button in the board's header, and in the corner menu
on a phone; a round only read as a go page or a landing has none. Show fills the screen with one step
at a time, the browser's full screen where it gives it and the whole window where not, on a served
page and a saved one, sent or not.

- **What it walks**, in page order over the round's blocks (`showSteps`, `src/show.mjs`): each stage's
  `data-bit` elements, and a `strip` as one step. Left out are `data-own` elements, whole or inside a
  step, the questions, `markdown` blocks, and every comment, fold and Pull-out control. A step in a
  closed row, or in a tab not picked, is a step like any other: Show opens what holds it, and draws
  neither the row's heading nor the tabs, the bar naming the step.
- **The bar** names the steps and each name is a button; past seven, and on a phone, it names the
  current one and draws the rest as marks.
- **The keys.** Left and right, and the two buttons, are one walk: inside a strip they go through its
  screens and then on, and coming back into one starts at its last screen. The strip's own arrows and
  names move its screens alone. `T` adds the `data-hood` steps and lands on the first, and takes them out and
  returns to where it stood. Up and down scroll a tall step. No other key reaches the page under it.
- **The way back.** `Esc`, Leave, or leaving the full screen the browser's own way returns to the
  exact scroll place, the strip to its screen, each row and tab to how the reader had it, comment mode
  to what it was, and the focus to the button.
- **A push while it is open** (an amend, a Send elsewhere, a new round) leaves it on its step, found
  by name if it moved; a new round waits in the outline and is not shown.

Checked by `test/check-show.mjs`, and in a real browser by `test/browser-check-show.mjs`.

## A round that asks

A round that asks a question at its top level, and is no go page or landing (`nameOfRound`,
`src/round-name.mjs`), shows one question at a time (`src/question-page.mjs`), old rounds, sent ones
and saved files included. Nothing on the wire says so, and every question and picture is in the
page's markup. A go page or a landing keeps its questions in its flow.

- **The order**: the round's other blocks first, together, then each question in posted order. Back
  and Next go between them, and the bar on top goes to any: a step per question with its number and
  its pick, `Discuss in chat`, and Send with how many are answered or deferred ("Send 2 of 5").
- **The last question has Send in place of Next** (ADR 185). It is the bar's Send: the same guard on a
  question unanswered or a comment never added, named on both buttons until an answer changes how
  many are owed, the second press going, and off while the round is out. A sent round and a saved page have neither there.
- **The pressed button says what became of the press**, on any round the send bar sends: "Sending…" from the press itself,
  one held for a picture still loading too, then "Sent" for the second until the page goes back. One that did not go reads
  "Not sent, try again", the reason stands in the bar, every pick, note and comment is kept, and one press sends again.
  Discuss in chat reads "Handing over…", "Handed over" and "Not handed over, try again". A round another tab sent reads "Already sent",
  and so does one that reads "Not sent, try again" once the board has it sent (the answer to the press was lost, another tab or
  a relay sent it): the reason goes, and the page goes back as after any Send.
- **Until the page's script is live** the answers, Send and Discuss take no press, by pointer or key, and look as they
  will: nothing would hear one. A saved page and a page run with no script are never held so.
- **A round's only question with a note and no pick is not owed**: the note is the answer, so the first press sends. It
  goes out `unanswered` with its `note`, as ever. Beside another question a note alone is still asked about.
- **The part read first** (ADR 185) is drawn from what the blocks are; nothing on the wire says so.
  - It opens on a large heading: the first block's, when that is a `markdown` with a `title` or an
    opening heading, else the round's title without its work. Its first sentence is set as one line.
  - A `mermaid`, `html`, `compare` or `strip` block, and a text holding a diagram or an image, stands
    open at the page's width. A diagram's text is 14.5px at the least. A
    flowchart with no room for that as it was sent is laid out again as a graph of a page is ("The page
    kit"): left to right, then closer, then top to bottom, on a page under 720px top to bottom at once,
    and again when its width changes. Where no way has room the narrowest scrolls, as any other kind of
    diagram does. The page keeps its scrollbar, so a drawing's height never moves its room.
  - A numbered list in the first block, and any list under a heading, a title or an all-bold line that
    starts with Decided, Settled, Fixes, Fixed or Defaults, or says "taken for you", "fixes taken", "veto",
    "unless you" or "comment to", is drawn as numbered lines. A text that says one of the last three under
    any other title stays open where it stands, under that title.
  - Every other `markdown` with a name and every `code` with a title or a path is a closed row: the
    name, its points or lines counted at the right, its `status`. A text with no name stays open.
  - The blocks keep their order, and no text is cut under Show the rest. A name in the outline and
    any jump into a row open it, an amend leaves it as it was, and a downloaded round has all open.
  - The button at the foot counts what follows: "To the 3 questions".
- **A question** has its prompt, explainer, options, note and Defer on the left and its pictures on
  the right, one shown at a time by name; under a 1000px window the pictures stand under it. One with
  no picture stands alone in the middle.
- **The pictures**, in order: each item of `context`, then each option's `block` or `preview`, then
  `today`. A `compare` gives one per side. A context item is named by its `title`, else a text's
  opening heading, a file's name, or its kind; an option's picture by its label. Picking an option
  shows its picture; showing a picture picks nothing. A stage fills the pane and scrolls inside.
- **What lands on its question**: `#question:<round>:<id>` (its round alone where the question is gone), a picture's address, the questions left, a Send stopped by a
  question unanswered or a comment never added, and Cmd+Enter. An amend, a reload in the same tab and
  a round arriving while a question waits or holds an answer keep the question on screen. On any other
  unsent round, a go page or a landing too, a round arriving takes the page only from a reader on the
  newest round who has no pick, note or comment being typed there.

After a Send or Discuss the page goes back, about a second later, to the view its round was opened
from: another round of the board, or the address the tab came from (Flow, Boards with its search, a
front page, another board on the round it showed). A tab that came from none of them goes to Flow at
`/`. Whatever else waits on the board, and what is typed there, stays in the browser ("Unsent
answers" below). The daemon's pages send no referrer, so the tab's `sessionStorage` holds the views
that led to the one on screen, the last 20 (`src/came-from.mjs`): each page adds its own address as
the tab leaves it, and a board adds each round opened from another. The latest view to open a round
is the one its Send goes back to, and no later Send goes back to a round just sent. The page stays
instead, and the send bar says why, where leaving would lose what is not sent: a comment, a pick, a
note or a picture the browser holds no copy of. A comment a Send held back is named in the send bar,
on the round the page goes back to as well: the daemon drops a comment on a block the board no longer
holds, so one whose screen left its strip, or whose block an amend took away, is not sent.

**The yellow button** in the header leads back to the round that waits, on every kind of round but that
one: the round this tab last left that is still `owed`, else the owed one of the work posted first. A
round left with a pick, a note, a comment or a picture unsent counts until it is sent, closed or asked
past or not. It reads "Back to the open question", or "Back to the page that waits" where that round asks
nothing; "Open question" and "Page that waits" where the header is narrow, and an arrow of that name on a
full-page round where it is narrower still. The tab's `sessionStorage`
holds the rounds it left, the last 20 (`cb-left`, `src/left-round.mjs`); a reload leaves none. What each
round is comes off the list of rounds, so the button follows it on every push and catch-up. The press is a
return: the views are cut to those that had led to that round, or, to one the tab never came from, to the
last that was no round, so its Send goes where it would have gone without the detour. The round stands on
the step it was left on. A page opened from disk has no such button.

### Full size

The Full size button over a question's pictures, whatever the picture is, or the Pull-out on a strip's
screen, opens those pictures over the whole window (`src/full-size.mjs`), on the one in view. The
Pull-out on a mock or a diagram anywhere else (top level, a compare side, a context item or an
option's card in a round's flow) opens that picture alone: no names, all else the same.

- **The bar** has the way back with the question's prompt or the strip's title, the name of every
  picture where there are several, zoom for a diagram, Before for a screen that has one, Comment on a
  mock or a diagram, Download on the same, and Pick on an option's picture. Pick is not there on `today`, a context item, a sent round
  or a saved file; it picks and goes back, with comment mode on too. For 600 ms after a mock's
  `key` changed the picture it takes no press, since the mock's own script can send one too.
- **The parts** of the picture in view are listed beside it, in a row under it below 1000px: a mock's
  `data-part` elements, else its `h1` to `h3` headings; a text's headings. Under two there is no list.
- **Keys**, wherever the focus is, a mock included: left and right change picture and go round, up and
  down go to the part before or after, `Esc` goes back, once an open comment box has had it. On a diagram `+` and `-` zoom, and Shift with an
  arrow moves it. A field keeps its arrows, and no chord sends.
- **The way back** is the same question, strip or block, the picture then in view, and the place in it.
- **The pictures stand where they stood in the document.** Their box goes to the browser's top layer
  and the page round it is hidden, so no frame is moved or loaded twice: a mock keeps its state, and
  comments are made, pinned and listed on the same elements as beside the question.
- **A push while it is open** leaves it on its picture; a round that arrives waits, and it closes when
  its question, strip or block is gone, or an amend left it no picture.
- **An amend that makes the round another kind of page** (a Fire joins its questions, or a post names
  it) has the page read again, on the round and with what was typed: at once where it is on screen,
  when it is opened where it is not, never under Show or full size but as they close, and not while
  this tab alone holds something unsent, a pasted picture is on its way or a Send is out.

Checked by `test/check-full-size.mjs`, and
in a real browser by `test/browser-check-full-size.mjs`.

## Comment mode and the comment box

A reader comments on one part of a mock (`html`) or a diagram (`mermaid`) by turning comment mode on
and pressing the part (ADR 186).

- **The Comment button** turns the mode on and off, and stands in the bar above the mock: beside Full
  size over a question's pictures, in a strip's bar, in the head of a mock or diagram standing alone
  (a compare side and a context item too), and in the bar at full size. On a go page, a landing and a page board
  the header's switch does it for the page and no mock has its own; on a phone it is Comment in the
  ⋯ menu. Every button shows the one state, which outlives an Add. There is none where nothing can be commented on: a
  sent round, a saved file, a page board nobody waits on, a round with no mock or diagram.
- **With it on**, the part under the pointer is framed and a press takes exactly that element. An
  empty spot of a mock takes the whole mock, one beside the nodes of a `mermaid` block the whole diagram. By keyboard a part is a stop of the Tab key, and pressing a mock's own
  button there opens the box on the whole mock or diagram as it turns the mode on. Answers work as with it off.
- **The box** (`src/comment-box.mjs`) is the block's comment form, in the browser's top layer by its
  part: 10px under it and somewhat to the right, else over it, else beside it, inside the window. The
  page and the mock stay where they are. Where a mock says its part stands is the mock's own word, so
  the box stays inside what is seen of the mock where it fits there without covering the part, and off
  the page's controls over and under it. In a mock too low for that it reaches past the edge, and it
  lies on a part that is itself more than half of what is seen. It follows its part as they scroll,
  stands at the mock's nearest edge while the part is out of view, and fades out while the whole mock
  is. Where it would cover what the keyboard has the focus on, it stands beside that instead, still
  open, until the focus goes on. It names the part and has the text, pasted pictures, Bigger part,
  Cancel and Add.
- **Bigger part** goes to the next element round the part that is visibly larger, then to the whole
  mock, then back to the part first pressed; from a node straight to its whole diagram. What is
  written stays. It steps past a part whose comment is sent.
- **The keys.** Enter adds. `Esc` closes an empty box and does nothing to one that holds text or a
  picture; turning the mode off treats them the same way. Cancel closes it and drops what it holds, a queued comment
  being changed staying as it was. One empty box is open at a time.
- **The number** of a comment stands to the left of its part, level with the part's first line, so in a
  list it reads as its own row's, and after that line's words where the mock has no room before them. On
  a diagram's node it stands at the corner, up and to the left. It stays inside the mock and clear of
  any other: several on one part stand in a row, in order. A comment on the whole mock has none.
  Pressing it opens the comment: one not sent in its box, to change or delete, a sent one's text to
  read. An entry in the list under the mock does the same and brings its part into view, or says that
  the part is gone.
- **A second press on a part** of a mock adds a second comment: a frame's script can forge the press. On a node of a
  `mermaid` block, which has no frame, it opens the one not sent. A part whose comment is sent takes
  no other; the other nodes of its diagram do.

Checked by `test/check-comment-box.mjs`, `test/check-click.mjs` and `test/check-comment-mode.mjs`,
and in a real browser by `test/browser-check-part-comment.mjs`.

## Unsent answers (the browser's own copy)

What a reviewer makes on a served board page and has not sent is kept in that browser as it is made
(`src/drafts.mjs`), and stands there again after a reload, a closed tab or a visit to another board.
Nothing of it reaches the daemon before Send, and no page asks before it is left: where a tab alone
holds some of it, or reads a pasted picture still, a round of another board pressed in the outline, in
the list of rounds or on the yellow button opens in a new tab. That link is an opener
(`rel="opener"`), so the browser copies this tab's `sessionStorage` into the new one: it stands on the
question this one left it on, and its Send goes where this one's would have. A `file://` archive
keeps and reads none. Storage belongs to one address: the board opened over its away name keeps its
own copy, apart from the one at `127.0.0.1`.

**What is kept, one `localStorage` key per field**, `cb-draft:<board>:<round>:<kind>:<id>`, written
when that field changes: `pick` (a choice, a list of them, a text answer or a rank order), `note` and
`defer` by question id; `comment`, one queued comment, by its queue id; `form`, a comment box still
open with text or a picture in it, by block id, which comes back open beside its part: the fields of the anchor its comment would be stored with, and
with them `text`, `editing`, the queue id of the comment it changes or `null`, and `first`, the anchor first pressed, once Bigger part has left it; `images`, by composer
(`note:<id>`, `answer:<id>`, `comment:<id>`). The bytes of a pasted picture are a row in IndexedDB
(`cb-drafts`, store `images`), named by id from the `images` or `comment` field holding it, and a row
no field names is deleted at the next page load. Two tabs on one board write only the fields they
change, so the later change to a field wins and neither erases the other's. A queued comment one tab
rewords or deletes is reworded or gone in the others, as the browser tells them and again at a Send;
`{ gone: true }` stands under a deleted one's key, since a key that is only missing says nothing. So
does `{ reworded: true }` where a full browser had no room for the new words: they stand in that tab
alone, and the others hold the comment back from their Sends and say so.

**When it comes back**: text before the page is wired, through the variables a push re-renders from,
so chips, counts, pins and the queue agree. Pictures land a moment later, and a Send or an Add
pressed before then waits for them, three seconds at most. One the browser let go of is said in the
send bar, and a Send or Discuss held for it does not go: the next press sends the words without it. A
queued comment that was that picture alone stays queued. One not back within the three seconds keeps
its place, through a rewording or another picture beside it, and the next load asks for it again. The
deadline's own Send of a page round goes with every comment that has words, a press then held for a
picture too. A comment on a strip's screen follows that screen by its title, as
it does in an open tab.

**When it is dropped**:
- The round is sent, by this tab, another, or a relay. An `abandoned` round still takes a Send, so
  it keeps what was made on it.
- An amend changes a question or a commented block: that block's pick, note, defer and open comment
  box go, whether a tab was open or not. Queued comments and pictures stay, as in an open tab, and so
  does the answer to a question whose context alone changed. A comment whose own block is gone (an
  amended question's pictures take new ids) is listed as lost on the top-level block it sat in, its
  `under`, until it is deleted or its round is sent.
- The browser holds over 2,000,000 characters or 200 MB of pictures across all boards when a board
  opens: rounds of other boards go, the longest untouched first, and over the pictures alone only
  rounds that hold one. A write the browser refuses makes room the same way.

Storage that is off, full or refused never breaks the page: what cannot be kept lives in the tab
alone, and the store's older copy of that field goes, so no reload brings back words since changed.
A page round whose wait ended while no tab was open sends its kept comments when the page is next
opened, as an open tab does at the deadline.

## Saved files (ADR 154)

A served board page saves two kinds of file, both made in the tab (`src/ui.mjs`, the pure half
in `src/round-export.mjs`). A `file://` archive saves neither: its controls are hidden and off.

**A round's file** is what Download round saves on a question round or a named one, sent or not,
and what Download saves for one board diagram at full size. It is a copy of the round as drawn: the
decisions table, every question after the other with its answer, the pick marked and each picture
under its name (`today` among them), each diagram as SVG, each image as a `data:` URL, and each
mock inside the round as a still copy, its `srcdoc` with every script, inline handler and
`javascript:` address removed, in a frame sandboxed with nothing allowed. A diagram whose source
stands in that `srcdoc` (`<pre class="mermaid">`) is drawn into the copy, in the library's own
colours. The file's own policy is `default-src 'none'` with inline styles and `data:` images,
fonts and media, no form and no `<base>`: no script runs in it and it fetches nothing.

It opens in the theme the page was read in when it was saved, whatever the machine it is opened
on is set to, and prints light: a diagram saved from a dark page is in the file in both.

**A named round's file** is its page, under one line naming the board, the round and when it was
sent. It has no decisions table: the pick is marked on the question where it stands. Each stage is
written into the file itself, in a declarative shadow tree (`<template shadowrootmode="open">`)
under the kit's stylesheet, so the file holds Inter once; a browser older than that (Chrome 111,
Safari 16.4, Firefox 123) shows the stages empty. A closed row is closed in it and opens at a press;
what stood behind tabs stands one part under another. Each graph is in the file drawn every way "The
page kit" tries, and container queries show the one the room takes. Folds open at a press and
print open. A copy button needs a script, so there is none, and a graph the library cannot draw
stays as its source.

**A saved board** is its `pages/<id>.html` with the sibling files it names ("Paths"). Opened from
disk it holds every round, under the outline and the list of its own rounds, none of them said there
to wait: no other board of its mission, no front page, no Flow. Questions step, pictures open at full size and Show runs as on the board;
nothing can be answered, and nothing is read from the daemon or any host.

**A mock's own file** is what Download saves for one mock at full size (an `html` block, wherever
it sits in a round), and what Download round saves for a round drawn full page, which is one
mock. It is the mock's page, not a copy of the board's:

1. `<!DOCTYPE html>`, `<meta charset="utf-8">`, the file's policy and the stage's margin reset
   (`html,body{margin:0;padding:0}`), so the page opens in standards mode with no page margin, as
   it is drawn in a stage. The policy is
   `<meta http-equiv="Content-Security-Policy" content="default-src 'unsafe-inline' https: data: blob:">`,
   ahead of every script in the file: what is written in the file runs, `data:`, `blob:` and
   `https:` addresses load, and no `file:` address does, so a saved mock opened from disk loads
   nothing else off that disk (`SECURITY.md`, "A mock saved as its own file"). An `http:` address
   does not load either, and `eval` is refused, as it is in a stage on the board.
2. Where the board lent the stage its diagram engine (the block's source carries the `mermaid`
   class marker, "the board draws a stage's diagrams" above), the vendored engine's text in one
   inline `<script>`. It runs before any script of the mock, so a mock that checks
   `window.mermaid` before loading or importing an engine finds it and asks no address for one.
3. The block's `html` as the stage holds it, scripts included: the text that was posted, with a
   line ending of CR or CRLF read as LF, as a browser reads any attribute.

Nothing else of the board's rides in it, but the kit's stylesheet where the mock is a picture of the
kit's own ("The page kit"): no stage script, no address of the daemon, and no comment or answer of
the round. The mock's scripts run wherever the file is opened, with whatever that origin allows,
where the board ran them in a sandboxed frame at an opaque origin. An address the mock itself names (a second library by web address, an image off
another host) stays as written and needs a connection; the board fetches nothing to write in.

The tab reads the mock's source back out of its stage's `srcdoc`, the one place a page holds it
(ADR 122), by taking off what `buildStageSrcdoc` wrote around it, and reads the engine's text
from the board's own `mermaid-<hash>.js` beside the page, under the name that stage's own tag
carries: a tab left open across an upgrade holds stages that name the build before, and the
daemon still serves that file. The tab knows the board's stand-in by its first line, as its own
build writes it. A stage that opens on a script naming a file of that shape
(`mermaid-<16 hex>.js`) with anything else after the name is one a newer build wrote, its
stand-in worded otherwise: the tab cannot tell where that stand-in ends, so it reads no source
out of the stage and saves nothing.

One limit of the read, since nothing marks where the mock begins: a mock that draws no diagram
and itself opens on a script naming a file of that shape is misread. Followed by the first line
of the board's stand-in it is taken for a stage lent the engine, and is saved without its text
up to its first closing script tag; followed by anything else it is taken for a newer build's
stage and is not saved, and the reload its note asks for changes nothing. A mock that opens on
any other script, its own or an engine under another name or address, is read whole.

There is no second-best file. A full-page round whose stage a push sent held is read first; a
mock the tab still does not hold, or an engine the board does not hand over (the daemon stopped
or restarting), saves nothing, and neither does a stage the tab holds and cannot read, which
says the page is older than the board and asks for a reload. The control that was pressed says
which in a note under itself and in its own label, live again for another press. The note goes
at the next press.

The tab hands a mock's file to the browser as `application/octet-stream` under its `.html` name,
at an address dropped after a few seconds, so that address saves the file and never draws it at
the board's origin. A round's file is `text/html`.

## MCP surface

Three tools on the stdio shim: `ask`, which posts a board and blocks on it, `read`, which reads
one back (ADR 115), and `mission`, the missions ledger, each with its own subsection below. `ask` arguments mirror the board document:
`{ title, blocks, wait?, fresh?, mission? }`, where question blocks carry their questions by value and
content blocks carry a `source` ref. It posts a board and opens the tab on the thread's first
board. `mission`, a string, rides every post of the call as the body's `mission` (ADR 169, the
board document's refusals above); a call naming none sends none.

Whether it then waits is derived from the round just posted, not purely from `wait`: a round
carrying a question block anywhere in it (top-level, or nested in a question's `context` or a
`compare` side) always blocks on `/api/board/:id/wait`, emitting `notifications/progress`
throughout so the idle timer never fires. A round with no question blocks on `/api/board/:id/wait`
too, but only when it is a page board — one `html` block and nothing else — AND the call carried
`wait: true` (ADR.md entry 45, CONTEXT.md "Awaited"); every other content-only shape returns the
instant the post succeeds regardless of `wait`, packet `status: 'posted'`. `wait` defaults to
`false`, and the wall-clock cap either route blocks on is the same 50 minutes (ADR 157).

**The wait follows the round's stored deadline** (ADR 145, narrowing 47). Every post carries
`movingDeadline: true`, so the 50 minutes restart on each pick, note or comment the reviewer makes
on the round. The shim waits to the `awaitDeadline` the post answered, plus a grace (5% of the
cap, 250 ms to 5 s) that lets the daemon's own timeout branch be the one that fires; when that
instant comes with the wait still open it reads the round's stored deadline back through `read`
and follows a later one. A daemon it cannot reach then ends the wait at the last deadline read plus
the grace, and none outlasts the daemon's 24-hour ceiling plus the grace, so a wait the reviewer
keeps moving for a day still ends on the daemon's `timeout` packet. Against a daemon that answers
no `awaitDeadline` (one from before the field) the shim waits its own `CLAUDE_BOARD_TIMEOUT_MS` from
the post, as it always did.
`notifications/progress` run for the whole wait, their `total` the deadline followed. Under Claude
Code a wait that ends `timeout` names the answer watch on its round (`watch`, ADR 146; "The answer
watch" below).
The return condition is the post succeeding, never the tab opening: `open` is spawned detached and
this process never learns whether a tab appeared. Opening stays best-effort and its failure stays
non-fatal.

`ask` fails loudly and writes nothing, on three triggers: an unreachable daemon (returns the revive
command), a non-interactive session, or a session on which nothing can open a tab at all — an SSH
session on a machine with no display passes the first two checks and would otherwise post a board
nobody can see and block for the full wall-clock cap. Both session checks are below, and both are
`ask`'s alone: `read` skips them.

A daemon **refusal** (any 4xx, which is what a post carrying a reference that does not resolve
comes back as) is loud in a different key: the tool result carries the daemon's own message
verbatim — every failed reference's line of it — plus "the daemon is running, fix what was posted
and call `ask` again", and deliberately no revive command, since kickstarting a healthy daemon
fixes nothing and costs the reviewer the session.

The shim tracks one thread per CONVERSATION, not one per process (ADR.md entry 69): the first
`ask` call starts a new thread and opens its tab; every later `ask` call in the same conversation
pushes a round into the same live board (`POST /api/board` with `boardId` set) and opens no tab of
its own. A round landing with nobody watching is the daemon's stranded banner to raise, not the
shim's tab to force open. The first call opens no tab either when the response says `suppressed`
(ADR.md entry 91): some board somewhere already has a Watcher, and the banner announces this one
rather than a fresh tab stealing focus from the reviewer sitting on that one. `CLAUDE_BOARD_NO_OPEN`
and the "nothing here can open a tab" refusal are unchanged and sit outside this: they are about
what this machine *can* do, and suppression is about what it *should*. `bin/authorize.mjs` still opens a tab, being the standalone recovery
command a reviewer runs deliberately.

**`fresh`** is what separates one conversation from the next, because nothing else can. Claude Code
does not restart stdio MCP servers on `/clear`, so this process — and the board id it holds in
memory — outlives the conversation that minted it, and no session id reaches the shim by
environment variable, by `initialize` handshake or otherwise. The agent's own context is the only
place the boundary is visible at all: after a `/clear` it is empty, so "have I posted a board in
this conversation?" is a question the agent can always answer. `fresh: true` means "no", and the
shim clears `session.boardId` and `session.thread` on it, so this call mints a new thread and opens
its tab; the board it walks away from has its open rounds closed through
`POST /api/board/:id/abandon` above. The clear happens first and unconditionally — a daemon that is
down cannot wedge a new conversation onto the old one's board — while the abandon waits for this
call's post to actually land, because a refused post (ADR 112) must close nothing: the previous
conversation's open round is still the reviewer's until something replaces it, and a re-post with
the reference fixed is what closes it. The abandon itself is best-effort, its failure a stderr
line. Every result text of a `fresh` call names the board it walked away from, in one fixed
sentence: `Abandoned board: <url> (the board this conversation left by a fresh ask or a mission join
or leave, closed by this ask). Call read with that URL to collect any answer left on it.` A join
or leave through the `mission` tool declares the same boundary, since the board a shim reuses
keeps the mission it first linked to; joining again the mission the shim last joined keeps the
board. That id does not survive the boundary
any other way, and a reviewer answering after the abandon is exactly the case ADR 114 stopped
throwing away, so the URL is what makes the answer reachable at all. `fresh` on a conversation
that has posted no board is a
no-op: one board, one thread, one tab. Correctness rests on the agent passing it; nothing can
detect a missed one, which is why the manual has the agent state the board URL in chat each round
(a `/compact` is built from chat, not from tool results).

### The `read` tool

`{ board }` and nothing else: the board page URL an `ask` result ends with
(`http://127.0.0.1:<port>/b/<id>`, any port, since a URL from an earlier session still names an id
this daemon can look up) or a bare board id. Anything else is refused in the shim, before a request
goes out, because the value ends up in a URL path segment. It calls `GET /api/board/:id/read` and
hands the document back on the same three channels a packet rides:

```js
{ board, thread, title, url,
  rounds:   [ { n, title, status, awaited, deadline } ],
  answers:  [ { id, round, prompt, widget, status, choice, note } ],
  comments: [ { n, blockId, blockKind, anchor, part?, text, shot?, round, createdAt, lost? } ] }
```

The text channel carries a line per round and a line per stored entry, each naming the round it
belongs to, because an MCP client may keep only `content`: telling round 4's late answer from
round 1's settled one has to be possible without opening the board. `awaited` is the product's
"this round has an open wait", not the raw mint-time flag; `deadline` is left where it was, so a
reader can see when the wait died.

It exists because a stored answer had exactly one way out (the next packet a wait on the same
thread returned) and three ways to be stranded: a lapsed round in a conversation that asked nothing
further, an abandoned board no thread ever waits on again, and a new conversation holding nothing
but a URL. It is a **pure read**, and that is the whole decision (ADR 115): no delivered mark, no
ledger write, no session state touched, so reading a previous conversation's board never makes it
this conversation's board, no credential can burn an answer by reading it, and a board written
before ADR 107 reads exactly like any other rather than being adopted into a rule it was never part
of. The accepted cost is the redelivery named under "Packet" above.

Neither session check below applies to it. `ask` refuses a headless session and a machine that
cannot open a tab because it would otherwise put a board in front of nobody; `read` puts nothing in
front of anybody and writes nothing, so an unattended run collecting an answer left overnight is a
legitimate caller rather than the case those refusals exist for. A missing or rejected local secret
refuses it exactly as it refuses `ask`, in the same words, naming the tool that was refused: "read
refused: ... The claude-board daemon only serves a tool call from a caller holding the local secret
at ~/.config/claude-board/secret".

### The answer watch

`bin/watch.mjs` (ADR 146) is what a Claude Code session runs when its `ask` ends `timeout`: the
packet's `watch` names the command, absolute, so nothing has to find the clone. Claude Code
re-invokes a session when its background call ends, and keeps a session whose background call is
still running, so the watch's exit is the wake.

```
node bin/watch.mjs --board <id> --round <n> [--hours <h>]
  0    round n was sent: prints its collect answer on one line (see
       "POST /api/board/:id/collect"), and the round is spent
  2    the round was abandoned, or the board or round is gone: prints `abandoned` or `gone`
  3    the daemon did not answer twice in a row: prints `board down`
  124  the bound passed with the round still open: prints `timeout`
  64   usage
```

`--hours` defaults to 24 and is clamped to 24. One `POST /api/board/:id/collect` per poll, every
30 s (`CLAUDE_BOARD_WATCH_INTERVAL_MS` overrides, for checks), the last landing on the bound, so a
Send reaches the session within a poll and its wake. Each poll names the processes the watch runs
under (`session`) and the time it started (`startedAt`), so a round handed to another session, or
reopened since the watch started, ends it `abandoned`. Port and credential as the shim's:
`CLAUDE_BOARD_PORT`, else the port record beside the secret, else 7391, and the local secret
(`CLAUDE_BOARD_SECRET_FILE` relocates it). A Send after the bound is stored like any late Send and
read back through `read`.

### The `mission` tool

```js
{ action: 'list' | 'read' | 'write' | 'join' | 'leave' | 'binding' | 'seen' | 'order' | 'resent' | 'relay' | 'ack',
  key?, all?, fields?, session?, phase?, takeover?, text?, board?, round?, answers?, words?, order? }
```

Any agent (Claude, Codex, OpenCode) writes its own work's status here, never case content
(ADR 123). One daemon call per action, each the route of "The missions routes" or the relay
above:

```
list    { all? }                              GET  /api/missions, `?all=1` when all is true
read    { key }                               GET  /api/mission/:key
write   { key, fields, session? }             POST /api/mission/:key, with fields as the body;
                                              with session, POST .../session first with
                                              beat: true (a heartbeat only), and a 409
                                              there writes nothing
join    { key, session, phase?, takeover? }   POST /api/mission/:key/join (never now)
leave   { key, session }                      POST /api/mission/:key/leave
binding { session }                           GET  /api/binding
seen    { key, order, session }               POST /api/mission/:key/order/:id/seen
order   { key, text }                         POST /api/mission/:key/order, kind 'pm'
resent  { key, order }                        POST /api/mission/:key/order/:id/resent
relay   { board, round, answers?, words }     POST /api/board/:id/relay; board is a board URL
                                              or a bare id, as `read` takes it
ack     { key, order }                        POST /api/mission/:key/order/:id/ack
close   { board, round }                      POST /api/board/:id/abandon, with this shim's
                                              session and round as the body
```

The `reopened` entries of a join and of a binding (ADR 151), the second being where a takeover's
taker reads them, each carry `url`, the board's page as the shim builds it from its own port,
never the one in the daemon's answer, and from a Claude Code shim `watch`, the answer watch's
command for that board and round, as a `timeout` packet names one (ADR 146). `close` closes one
reopened round of the calling session's for good, answering `{ ok, board, closed }`: the way out
of a reopened round it does not want. `closed: []` says the round was not this session's, not a
reopened one, or not open. A shim that cannot name its session (its parent process's start did
not read) refuses `close` and sends nothing.

`session` is the caller's own current session id (Claude Code's `CLAUDE_CODE_SESSION_ID`, read at
the call, since a `/clear` changes it), passed by the agent; the shim never supplies one, since
the id it was spawned under goes stale at a `/clear`. It sends the session as `id` beside its
parent process's `pid` and `procStart`, as a board post names its session, so the daemon follows
the session under a new id. A write's heartbeat on a mission not yet stored is skipped, and the
write creates it.

`key` matches the store's key pattern, `all` and `takeover` are booleans, `fields` an object,
`phase` a phase, `text` non-empty and `order` an order id; an argument off its shape, or an unknown `action`, is refused by the shim before any
call, naming the argument. The daemon's answer comes back as JSON on the text channel and as
`structuredContent`. A refusal is the tool's error (`isError: true`) with no packet fields: the
daemon's own, as `mission <action> refused by the daemon (HTTP <status>): <message>`, and a daemon
that cannot be reached, or a missing or rejected secret, in the words `ask` and `read` use for
the same, naming `mission`. Like `read`, it skips both session checks: a status write shows a
human nothing, and the sessions that write most are the ones nobody watches.

### MCP shim environment

Additive to `CLAUDE_BOARD_HOME` / `CLAUDE_BOARD_PORT` above.

```
CLAUDE_BOARD_TIMEOUT_MS       wall-clock cap on the blocking wait, default 50m (3_000_000,
                               ADR 157) -- shared by the daemon's own /wait cap.
                               The daemon stamps a round's deadline with it and moves it
                               to now plus it (ADR 145); the shim waits to that stored
                               deadline, and to this cap only on a daemon reporting none
CLAUDE_BOARD_WAIT_CEILING_MS  shortens the 24h ceiling on a wait whose deadline moves (ADR
                               145), for checks; never lengthens it. Shared by the daemon's
                               /wait ceiling, which the shim outlives by its grace
CLAUDE_BOARD_PROGRESS_MS      notifications/progress cadence, default 20_000 (20s)
CLAUDE_BOARD_POST_TIMEOUT_MS  timeout on POST /api/board only, default 10_000; never applied
                               to the /wait call, which must survive the full wall-clock cap
CLAUDE_BOARD_CREATE_TIMEOUT_MS
                               how long the THREAD-CREATING post may run, as opposed to how
                               long the call waits for it (above), default 3x that. The first
                               post carries no board id, so a lost response leaves a board the
                               shim cannot name; letting the post outlive the call that made it
                               is what lets the retry join it in the shim, and a repeat after it
                               ends is the daemon's first-post repeat
CLAUDE_BOARD_ONE_SHOT=1       declares a poster that runs the shim for one call and exits
                               (the stand-in poster): a thread-creating post it loses is not
                               repeatable, since its next post is a new process the daemon
                               cannot match, so the timeout message says to look for the
                               board first instead of calling again
CLAUDE_BOARD_RETRY_MS         reattach backoff after the daemon drops a held-open wait,
CLAUDE_BOARD_RETRY_MAX_MS      default 250ms doubling to 2_000ms: short enough that a launchd
                               restart reattaches at once, capped so a longer outage is not a
                               hot loop
CLAUDE_BOARD_HEADLESS=1       forces the non-interactive refusal regardless of entrypoint --
                               also the documented manual opt-out: set it deliberately on a
                               machine that COULD open a tab, to use the terminal this session
CLAUDE_BOARD_NO_OPEN=1        skip opening a tab at all (checks only; never set by a user) --
                               opening deliberately SUPPRESSED, which is why this does not
                               also trip the "cannot open a tab" refusal: a real caller never
                               sets it, so that refusal only fires where it is unset
CLAUDE_BOARD_OPEN_CMD         command used to open the board URL, default `open`. Setting this
                               on a non-darwin machine is what satisfies the "cannot open a
                               tab" refusal for real: it is the one way a caller states that
                               something CAN show a human the board
CLAUDE_BOARD_ASSUME_PLATFORM  overrides process.platform for the "cannot open a tab" decision
                               only (checks only) -- there is no second OS on the machine that
                               runs this suite to exercise the non-darwin branch on for real
CLAUDE_BOARD_CLIENT=background
                               a session the Master Chief started with nobody at it: it passes
                               the interactivity check as any declared client does, and `ask`
                               opens no tab; the board's own notification still fires.
                               CLAUDE_BOARD_HEADLESS=1 still wins over it
CLAUDE_BOARD_SECRET_FILE      where the local secret lives, default
                               ~/.config/claude-board/secret. Read by install.sh, the daemon
                               and the shim alike; a testing seam, not configuration. The away
                               file and the port record sit beside it
```

`bin/away.mjs` reads two of its own:

```
CLAUDE_BOARD_TAILSCALE_CMD    Tailscale's command line. Without it: `tailscale` on PATH, else the
                               one inside Tailscale.app
CLAUDE_BOARD_TAILSCALE_TIMEOUT_MS
                               how long one Tailscale command may take, default 30_000: with HTTPS
                               or Serve off in the tailnet it prints a link and waits
```

## Detecting a session with no human in it

Measured on Claude Code 2.1.220, not extrapolated: an interactive terminal session exports
`CLAUDE_CODE_ENTRYPOINT=cli`, while `claude -p` exports `CLAUDE_CODE_ENTRYPOINT=sdk-cli`. Both
export `CLAUDECODE=1`, so that variable discriminates nothing.

The shim therefore treats interactivity as an **allowlist and fails closed**: post only when
`CLAUDE_CODE_ENTRYPOINT` is one of `cli`, `vscode`, `jetbrains`, `ide`, `claude-desktop`,
`claude-desktop-3p`. Any other value — and an absent value — is a session with nobody watching,
and `ask` refuses before anything is posted or written. `CLAUDE_BOARD_HEADLESS=1` forces the
refusal regardless, which is the hook an unattended runner sets. `ask` is the whole scope of this
section and of the tab check below it: `read` and `mission` show a human nothing, so they run in a
session both of them refuse (see "The `read` tool" and "The `mission` tool" above).

**Codex and OpenCode export no entrypoint an MCP server can read**, so for them the registration
itself is the declaration (ADR.md entry 116): `install.sh` step 5 bakes `CLAUDE_BOARD_CLIENT=codex`
into Codex's `env` table and `CLAUDE_BOARD_CLIENT=opencode` into OpenCode's `environment`, and a
non-empty `CLAUDE_BOARD_CLIENT` passes the allowlist above. The value names the client for the
reader; the guard checks only that it is set. A hand-written registration for some other client
sets it the same way, and in doing so takes on the promise Claude Code's entrypoint makes for it:
a human is at the keyboard of every session that loads this registration. Codex hands a stdio
server an allowlist of the parent environment plus that `env` table and nothing else, so the
declaration has no other way in there, and neither does `CLAUDE_BOARD_HEADLESS` from a shell.

Known residual gap, deliberately not papered over: `/nightly` and `/loop` run *inside* an
interactive session, so the entrypoint still reads `cli` and no env check can see them. That is a
rule those commands must carry, not a mechanism the shim can enforce. `codex exec` and
`opencode run` are the same gap one step out: they load the same registration as the interactive
TUI, so the declaration passes there too. The rule an unattended run carries is to leave the
board out for that run: `codex exec -c mcp_servers.claude-board.enabled=false`, and for OpenCode
either `CLAUDE_BOARD_HEADLESS=1 opencode run` (OpenCode does pass its environment through) or
`OPENCODE_CONFIG_CONTENT='{"mcp":{"claude-board":{"enabled":false}}}'`.

**A background session declares itself the same way** (ADR 127): `CLAUDE_BOARD_CLIENT=background`
is a non-empty value, so it passes the allowlist, and the shim reads that one value as nobody at
the terminal: `ask` posts and waits as ever and opens no tab, and the round reaches the PM through
its Banner and Flow. The Master Chief's launcher sets it on the sessions it starts;
`CLAUDE_BOARD_HEADLESS=1` still refuses over it, and a `claude -p` run without it is still refused
by its entrypoint. Setting it makes 116's promise for the session, so an unattended run never
carries it.

**A third, distinct refusal: the daemon cannot open a tab.** SSH onto a machine with no display
exports `CLAUDE_CODE_ENTRYPOINT=cli` and reaches the daemon fine, but `openBoardTab`
(`bin/mcp.mjs`) silently no-ops on a non-darwin platform with no `CLAUDE_BOARD_OPEN_CMD`
configured — there is no mechanism at all on that machine to put a tab in front of a human. So
`ask` refuses up front, before anything is posted: platform is `darwin`, or `CLAUDE_BOARD_OPEN_CMD`
names an explicit opener, or refuse. This is checked independently of the interactivity allowlist
— a session can be interactive and still have nowhere to show the board — and, symmetrically with
`CLAUDE_BOARD_HEADLESS=1`, is not tripped by `CLAUDE_BOARD_NO_OPEN=1`.

## The prose-vs-shim checker

`src/prose-check.mjs` parses a prose file and asserts it against the shim's live `tools/list` and
this document: the file is substantial prose, it names the tool (default `ask`) literally, that
tool exists, every argument its live schema declares is named in the prose, no argument it claims
is missing from the schema, and every `kind:`/`widget:` in a worked example is one the `### Blocks`
section above defines. An argument counts as named either backticked or as an object key inside a
fenced code block (`title: '…'` or the ES6 shorthand `title,`) — never a bare substring match,
since `title` and `blocks` are ordinary English words. `delegatesTo` swaps the two "documents the
call" assertions for "names the skill that owns the call", for a caller that points at the manual
instead of restating it.

`test/check-skill-prose.mjs` runs it against `skills/claude-board/SKILL.md` on every
`node test/run.mjs`, and adds the opposite duty: every block kind, widget and packet status this
document defines must **appear** in the manual, since one it omits is one no caller will reach
for. `test/check-prose-check.mjs` proves the checker itself against fixtures
(`test/fixtures/prose-check-*.md`), in both directions.

Named exports: `checkProseFile` (the one-call entry point — spins up a throwaway daemon and shim,
never a real install), `assertProseMatchesShim` (same, printing each assertion and throwing one
readable summary Error), `formatFailures`, `checkProse` (the pure battery), `getLiveTools`,
`parseBlockShapes`, `parsePacketStatuses`, `extractClaims`, `extractFencedCode`,
`argumentNamedInProse`, `resolveInstalledRoot` and `loadInstalledChecker`. The module's own header
is the reference for how a caller outside this repo finds the file (the `WorkingDirectory` key in
the installed LaunchAgent plist) and for the small bootstrap that inlines it.

Reach for that bootstrap last. In order of cost: a caller that restates no protocol needs no check
at all, which is now every caller but one; a caller making a single vocabulary claim asserts it
against the installed manual at `~/.claude/skills/claude-board/SKILL.md`, a plain file read; only
a caller needing the full battery against a live shim pays for the bootstrap.

## Checks

`node test/run.mjs` runs the checks named in its own list — among them `check-pure`, `check-http`,
`check-mcp`, `check-install`, `check-prose-check` and `check-skill-prose` — and each is also
runnable alone. The list is a literal in `test/run.mjs`, not a glob, so a new `test/check-*.mjs`
file is invisible to the suite until it is added there. The count is deliberately not written down
here; it was "five" for long enough to go stale twice. No browser, no network, no writes outside a
temp `CLAUDE_BOARD_HOME`. Every check that touches the local secret points
`CLAUDE_BOARD_SECRET_FILE` at its own temp dir first: the real `~/.config/claude-board/secret` is
never read, written, or rotated by a check run.

## One board per mission (ADR 150)

Added on top of the sections above, which still hold for a board one conversation posts to.

**Choosing the board.** A `POST /api/board` from a session bound to a mission (`session` names
its process, no `mission` in the body) lands on the mission's board: the latest board in the
mission's `boards` that is still stored, whatever `boardId` the post names. A mission with none
gets a new board at that round. When the board differs from the one the post named (or the post
named none and the board already existed), the response carries `moved: true`; a client takes
`boardId` and `thread` from the response as its own from then on. The rounds the posting session
left open on the board it named are closed as by a scoped abandon (below). A post naming the
mission its session is bound to is chosen the same way (ADR 169); a post naming a mission from a
session bound to none keeps the board it names.

**What a round records.** A round minted by a post naming `session` carries:

```
  session: { pid, procStart, id },   // the posting session; id from the session list, else null
  cwd?: '<absolute folder>',         // the folder its file references read from, when not the board's
  handedFrom?: '<session id>',       // set by a hand-over: the session that posted it
  reopenedAt?: '<ISO 8601>',         // set by a hand-over that reopened it (ADR 151)
  declined?: true,                   // its session closed it by number: never reopened
```

A round with no `session` (posted before this) is the board's first poster's (`board.session`).
On a mission's board a session bound to that mission posts from its own folder: `cwd` is
accepted on every round, not only the first. Elsewhere a `cwd` other than the board's is still a
400.

**Amend, `fresh`.** A post amends the latest open question round only when the posting session
posted it (by its id, or its pid and start) and, on a mission's board, from the folder that round
reads from; another session's first question, or one from another folder, opens a round of its own, and so does a question after a round a hand-over reopened. `fresh: true` on a post
says it starts a new conversation: it never amends, and on a board that already holds rounds it
closes the posting session's other open rounds there in the same write (each with an
`awaitExpired` event), sparing a reopened one (ADR 151). `bin/mcp.mjs` sends it on a `fresh` ask and on the first ask after a
mission join or leave, and sends `cwd` on every post while its folder exists: once it is gone (a
worktree removed after its merge) it sends none, and the round reads from the board's folder.

**Scoped abandon.** `POST /api/board/:id/abandon` takes an optional body `{ session: { pid,
procStart } }`: with it, only the open rounds that session posted close (by its id, or its pid
and start); without a body, every open round, as before, except on a mission's board, where it
closes only rounds no session posted. A session naming no `round` leaves open a round a hand-over reopened under it. With `round: n` only that round closes, when it is that session's and a hand-over reopened it, and it is stamped `declined` (ADR 151); any other round answers `closed: []`. A 400 unless a positive integer, and with no `session`. The stranded announcement is withdrawn only once no round is left open.

**Owed answers and comments** ride only packets of a round the same session posted (by its id,
or its pid and start): a shared board's late answer reaches the session that asked.

**Hand-over** (ADR 150, 151, 153). When a leave binds the session that asked to take over (`POST
/api/mission/:key/leave` with a takeover pending), the rounds the giver left unsent on every board the
mission links become the taker's: `session` is rewritten to the taker and `handedFrom` names the giver. A join that binds in place of a
session that went or that a launch replaced (the joined record's `session.ended`) hands that
session's rounds over the same way, and so does the bound process joining under a new id after a
`/clear`, for the rounds recorded under the id it had. Only rounds whose own `session` names the giver are
handed: one recording none stays where it is, and so do an earlier session's. A session that left
with no takeover pending gives too, at the next join (the record's `left`), whether its process
still runs or not, a join through a launch's reservation or queue included: to a session of
another id, and at no later join once every linked board was read and handed over. A board that
fails keeps `left` on the record, and the next join hands over again. That session joining again
under the id it left with is handed nothing, its rounds being its own still; under a new id,
after a `/clear`, it is handed them as any other, by its process, save a round recorded under
the id it joins with. No hand-over gives a session a round recorded under its own id, so the
round it asked after a `/clear` while bound, and one an earlier join already handed it, stay as
they were.
A session bound by a heartbeat alone (`POST /api/mission/:key/session`) is handed them at its
join. When it goes or leaves before one, they pass to the next session that joins, beside that
session's own: `left` names every session that left since the last join that was handed
every board, and each gives. A session whose join failed on a board passes on the same way the
rounds that board holds. When the session is taken over before its join, the leave that binds
the taker hands them over with the giver's. A session whose join was handed them ends the line:
the join after it is handed that session's rounds alone.

Each handed round that asks for an answer (it was minted with an `awaitDeadline`, or a question in
it) is **reopened in place**, whether the giver's boundary abandoned it, its wait lapsed or it still waited: `open`,
`awaited`, its deadline one wait (50 minutes) from the hand-over, `reopenedAt` stamped,
`abandonedAt` dropped. Its number, blocks and comments stand, so the PM's page keeps what it
holds. It counts in `GET /api/waiting` and the Boards page's Waiting on you again, and the join or
the binding names it (`reopened`, "The missions routes" above). The answer the PM sends on it
reaches the new session as a round of its own does: its next packet, `read`, or
`POST /api/board/:id/collect`. A sent round, a `declined` one and an abandoned round that asked
nothing are left as they are; an open round that asked nothing is handed without a wait. A
reopened round is the taker's from then on, so one it leaves unanswered reopens again at each
later hand-over, until it is sent or declined.

**Needs you** reads, on each board, the newest round of every session that posted there, one session being one by its id, or its pid and start to the second. A round a hand-over reopened holds the mission there too while it still wants its answer, whatever rounds its new session posted after it, until it is sent or declined (ADR 155); an older round never reopened does not, though its wait lapsed with it left open. A mission opens at the round of these that has waited longest, `/b/<id>#round:<n>`, which the board
page resolves by showing round `n`. `actions` come from each session's newest round only.
