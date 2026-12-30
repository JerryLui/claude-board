# claude-board

[![check](https://github.com/JerryLui/claude-board/actions/workflows/check.yml/badge.svg)](https://github.com/JerryLui/claude-board/actions/workflows/check.yml)

A local review surface for Claude Code, Codex and OpenCode. Instead of answering
questions one at a time in a terminal, the agent hands you a **board**: a browser page carrying every
open question, each with its real context beside it. Rendered markdown, a diagram, a code
reference, a side-by-side comparison. You answer in any order, click any rendered
artifact to comment on it, and submit once. The tool call returns the whole packet as
structured data.

Beside the decisions, the board keeps the status of the work around them. Each piece of
work is a **mission**, written by whichever agent works on it, and the board's home page,
**Flow**, shows what is on you first, then what moves without you and what waits on what. A
mission whose session ended on purpose while its work waits is parked, with what it waits for and
how it resumes. Stalled means its session died or went silent.

**macOS only, by construction**: launchd supervision, `plutil` linting, `open` for the
tab. No Linux or Windows path exists or is planned.

> **Pre-release.** A personal tool being prepared for release, not a finished product.
> Boards carry excerpts of the files you ask the agent to render, so read
> [SECURITY.md](SECURITY.md) before installing.

## What it looks like

![A reviewer working through round 2 of the sample board: they turn comment mode on and leave a comment on the mermaid flowchart, then go through the five questions one page at a time, the bar on top filling in - picking a single choice and typing a note, ticking two of five checkboxes, writing a free-text answer, dragging a rank row up so the list renumbers, and choosing between two rendered mocks, the picked one shown beside its question - before stopping on Send.](examples/sample-board-session.gif)

![Round 2 of the sample board, the page it opens on, the outline shrunk to icons at its left: a bar with the five answered questions, then the round's other blocks: a markdown block, a mermaid flowchart carrying two comments, one on the whole block and one pinned to a node, a highlighted javascript block and a diff block, a before/after compare of two rendered mocks, a strip of screens, and a button on to the questions.](examples/sample-board.png)

![Round 1 of the same board, one round back: a full-viewport kitchen-display mock with no card or column around it, a numbered pin on its "Confirm" button, the comment it anchors floating over the artifact, and the outline at the left listing the board's pictures, questions and rounds.](examples/sample-board-comments.png)

All three show one fictional review:
[`examples/sample-board.json`](examples/sample-board.json), every block kind and answer
widget, comments with their number on a diagram node and on an element inside a rendered mock,
and one on a whole diagram, which has none. The GIF is round 2 while it is still open, answered live; the two stills
are the same review once it was sent. **See it rendered, no clone required:**
[jerrylui.github.io/claude-board/sample-board.html](https://jerrylui.github.io/claude-board/sample-board.html).

A board grows in **rounds**: each post lands as a new page in the same tab, and the
outline on the left lists them, by what each one is. Earlier rounds stay readable; one already sent
is read-only, and one still unsent keeps what you typed and sends from its own page.

After installing, `npm run demo` posts that same sample board to your own daemon and
opens it. One command proves the daemon, the MCP registration and the browser hop all
work, without waiting for an agent to ask you something. It fails with a clear message
rather than hanging when the daemon is unreachable.

## Why

`AskUserQuestion` gives you at most four questions per call, in a terminal, with a
label and one sentence per option. A design review with a dozen open branches becomes
a serial interrogation, and each question arrives stripped of the context needed to
answer it. Reviewing anything visual is the same problem from the other side:
describing a reaction to a diagram in prose, when pointing at the thing would take two
seconds.

## Install

As a Claude Code plugin (the repo is its own marketplace):

```
/plugin marketplace add JerryLui/claude-board
/plugin install claude-board@claude-board
/claude-board:install
```

Or from a clone:

```sh
git clone https://github.com/JerryLui/claude-board.git ~/src/claude-board
cd ~/src/claude-board
bash install.sh
```

Both run the same `install.sh`: one idempotent command, and one click. It registers the
board with every client it finds on your `PATH`: Claude Code, Codex and OpenCode, in any
combination. Verify and revive:

```sh
curl -s http://127.0.0.1:7391/api/health          # expect {"ok":true,...}
launchctl kickstart -k gui/$(id -u)/claude-board  # daemon stopped answering
```

Authorizing a second browser is below, under "this browser is not authorized."

A session that was already running when you installed does not have the `ask` tool;
start a new one.

### Codex and OpenCode

The same install, no extra step. With `codex` on your `PATH`, `install.sh` runs
`codex mcp add` and copies the manual and the track skill to `~/.agents/skills/`, where
Codex looks for skills. With `opencode` on your `PATH`, it adds a `claude-board` entry to
`~/.config/opencode/opencode.json` (OpenCode merges that file with any `opencode.jsonc`
beside it, which is never touched), and OpenCode reads both skills straight from
`~/.claude/skills/`. Both registrations carry `CLAUDE_BOARD_CLIENT`, the declaration
the board needs from a client that, unlike Claude Code, exports nothing an MCP server
can read to tell an interactive session from a scripted one.

That declaration is the one thing to know: `codex exec` and `opencode run` load the
same registration, so a scripted run must leave the board out itself, with
`codex exec -c mcp_servers.claude-board.enabled=false` or
`CLAUDE_BOARD_HEADLESS=1 opencode run ...`. An `opencode.json` with comments in it is
left alone and named; add the entry by hand from the one the installer would have
written:

```json
"mcp": { "claude-board": { "type": "local",
  "command": ["/opt/homebrew/bin/node", "/path/to/claude-board/bin/mcp.mjs"],
  "environment": { "CLAUDE_BOARD_CLIENT": "opencode" } } }
```

### Requirements

- macOS. `install.sh` refuses anything else, before it writes a thing.
- Node 22 or newer, at a stable path (Homebrew's `/opt/homebrew/bin/node` or
  `/usr/local/bin/node`, or the system `/usr/bin/node`). Checked up front. A node
  managed by `mise`, `nodenv`, `fnm` or similar gets a warning: launchd would keep
  pointing at wherever that path was on install day.
- At least one client on your `PATH`: Claude Code (`claude`), Codex (`codex`) or
  OpenCode (`opencode`). Also checked up front; every one found is registered.
- Xcode Command Line Tools (`xcode-select --install`), for the one `cc` call that
  builds the launcher. Optional: without them the install still works, but cannot read
  references out of `~/Documents`, `~/Desktop` or `~/Downloads`. On a Mac with the
  certificate `claude-board-sign` ([INSTALL.md](INSTALL.md)) they are needed: the install
  stops without them and leaves the board as it was.

Nothing is downloaded: no `npm install`, no `node_modules`. Three rendering engines
are vendored under `src/vendor/` and digest-checked: `marked` and `prismjs` as
readable source, run server-side at post time; `mermaid` minified, served at view
time from the board's own assets, never a CDN.

### What it touches

About eight places, all under your home directory:
`~/Applications/claude-board.app` (the launcher), `~/Library/LaunchAgents/claude-board.plist`
(the launchd job), `~/Library/Application Support/claude-board/` (the board store, your
review history), `~/.config/claude-board/secret` (the local auth secret),
`~/.claude/skills/claude-board/` (the manual Claude Code and OpenCode read),
`~/.claude/skills/track/` (the track skill, naming this clone's `bin/track.mjs`),
`~/Library/Logs/claude-board/` (logs), and each client's own MCP registration
(`claude mcp add`, `codex mcp add`, one key in `~/.config/opencode/opencode.json`). With
Codex found, two more: `~/.agents/skills/claude-board/` and `~/.agents/skills/track/`, its
copies of the two skills. No sudo,
no network beyond the loopback checks of the daemon it started.

A plugin install adds a ninth: `~/Library/Application Support/claude-board-checkout`,
a code copy `install.sh` makes and re-runs from. Claude Code sweeps old plugin versions
from its cache, so nothing durable may point into it. The plugin itself registers no
MCP server and no manual: a plugin-registered server would rename the `ask` tool, so
`install.sh` stays the single registrar either way.

### Updating

The clone is a build input, not what the daemon runs. A `git pull` or a plugin update
changes nothing on its own; run `bash install.sh` or `/claude-board:install` again to
take it. Idempotent: nothing that already matches is rebuilt, which is what keeps the
permission clicks below from being asked again.

### The one click: folder access

macOS gates `~/Documents`, `~/Desktop` and `~/Downloads` per application. The installer
builds `~/Applications/claude-board.app`, a small signed launcher that runs the daemon,
and macOS asks once whether *that* may read the folder. The grant belongs to the
launcher alone, never to `node` itself, the same permission with a vastly wider blast
radius ([SECURITY.md](SECURITY.md#defended)).

Refusing is a real option: everything works except references into those three folders,
which render as `cannot read <path>: EPERM`. Reversible either way under
**System Settings → Privacy & Security → Files and Folders**.

An update that changes the launcher makes it a new app to macOS, which asks again. A
certificate of your own keeps it the same app ([INSTALL.md](INSTALL.md), "A certificate, so
an update keeps its access"): the first signing with it asks for the Mac's password (choose
**Always Allow**) and one last Allow for Documents. Later updates should then ask nothing,
which no real update has shown yet.

Every install asks the daemon to open a file under `~/Documents` after its health check,
because a rebuilt launcher can lose the grant while the board answers health. Refused, the install still registers the board but fails (`✗ health`,
exit 1) with the steps that grant it again:

```sh
tccutil reset SystemPolicyDocumentsFolder io.github.jerrylui.claude-board
launchctl kickstart -k gui/$(id -u)/claude-board
```

Then the next post referencing a `~/Documents` file prompts (re-running `install.sh` is
one): click Allow. A refusal you chose fails each reinstall the same way.

### The second click: notifications

The launcher posts the notifications claude-board raises: a pomodoro boundary, a round
left waiting on a board nobody is looking at, and one line a minute at most when missions
need you, stall or land. macOS asks once, at the end of
the install rather than hours later. Saying no costs the notifications and nothing
else. The first two each have a switch in the settings beside the clock on the home page,
and the rounds' Off silences the missions line too. All arrive as
banners by default, gone in seconds; set claude-board to **Alerts** under
**System Settings → Notifications** to make them wait for you.

### The menu bar item and the timer

Installing also adds a menu-bar status item: quick access to the boards still waiting
on an answer, so an open question is never further away than the clock, and a row
counting the missions that need you and those working, which opens the home page. The item also
carries an optional pomodoro-style work timer, **off by default** — installing
claude-board does not start a timer, add one to the home page, or notify you about
one. To opt in, flip the **Pomodoro timer** switch that leads the board's settings
panel: the timer then appears on the menu-bar item and the home page's clock. Even
switched on it starts nothing by itself; a timer starts only from the home page, or
from the optional session-start hook in [INSTALL.md](INSTALL.md), which is applied by
hand because `install.sh` never touches `~/.claude/settings.json`. Hide the icon
entirely with **Show in menu bar** in the board's pomodoro settings, independent of
the timer switch; the choice survives logout and reinstall.

### Stopping without uninstalling

`launchctl bootout gui/$(id -u)/claude-board` unloads the launchd job. It comes back on
next login, or on `bash install.sh`. Actual removal is `bash uninstall.sh` (below).

## Use

`install.sh` copies [`skills/claude-board/SKILL.md`](skills/claude-board/SKILL.md) into
`~/.claude/skills/claude-board/`, where Claude Code and OpenCode pick it up on their own
(and into `~/.agents/skills/` for Codex), so asking the agent to put its questions on
the board is enough. Any command, skill or session can also call the tool directly; in
Claude Code it is named

```js
mcp__claude-board__ask({ title, blocks, wait, fresh, mission })
```

and Codex and OpenCode list the same `ask` under the `claude-board` server with their own
prefix.

`title` and `blocks` are required; `wait` and `fresh` are optional booleans, and `mission`
an optional stored mission's key that links the board to that mission. `fresh`
starts a new board instead of adding a round to the one this conversation already has
open; [`SKILL.md`](skills/claude-board/SKILL.md) has the exact rule for when to pass
it. [PROTOCOL.md](PROTOCOL.md) is the wire format underneath.

A tab opens on the first call. A round shows one question at a time, its pictures and context
beside it. Answer what you want; unanswered comes back explicitly
marked, never defaulted. Add a note beside any answer. To comment on one part of a rendered
diagram or artifact, press **Comment** above it and click the part: a small box opens right
there, and **Bigger part** in it steps out to what is around. Answers work while Comment is on. A ranking
is put in order by dragging or with each row's up and down buttons. Then
**Send**, which sends the round on screen and takes you back to where you opened it from. What you
have not sent stays in that browser through a reload, a closed tab or a visit to another board.
Follow-up rounds push into the same tab as new pages.

Two other ways out: **Discuss in chat** returns immediately with whatever is filled in,
and a wall-clock cap (default 50 minutes) returns an explicit no-response. In Claude Code
that no-response names an answer watch the session runs in the background, so a Send in
the next 24 hours still wakes it. Closing the tab is deliberately *not* a cancel; the
board stays live and its URL reopens it.

An artifact posted on its own returns the moment it lands, since nobody is asked to
answer it. Pass `wait: true` to hold the call open instead: the page gains a send
control, and its comments come back in that same call. If the cap runs out first,
anything typed and not yet sent is filed to the board and reaches whichever agent asks
next.

`http://127.0.0.1:7391/boards` lists every mission, open or finished, and every board outside
one. Its search finds a mission, a go page or a landing by name, and what was asked, answered
or commented on any board. `GET /api/search?q=` answers the same as JSON, board by board.

Content blocks reference a file rather than quoting it, and the daemon snapshots the
file at post time. A reference that does not resolve refuses the post; so does a diagram that
does not parse, including a `mermaid` fence in markdown. The 400 names each broken diagram: fix
the source and post again, or post an unfixable fence by value with its language changed to code
(ADR 117).

### Flow and Boards

`http://127.0.0.1:7391/` is **Flow**, the board's home page, live. It opens on what only you can
move, each with the button that moves it; then comes a line for every other open mission, with its
steps as stops, or how far it is through its questions, go page, build and landing, and links to its
go page and its latest landing; then the waiting, parked and stalled ones, folded. A mission is one record across all of a
work's sessions (a design interview, the build, the landing), keyed by a short name, and
any agent writes it through the same server's `mission` tool, or a hook over HTTP
([PROTOCOL.md](PROTOCOL.md), "The missions routes"). It holds work names, phases, links
and summaries, never the content of the work. A mission reads stalled when its session's
process is gone, or it has been working and silent for fifteen minutes. Opening a mission
(`/track/<key>`) goes to the question that has waited longest on you, or to its **front page**
(`/track/<key>/front`): what it is, what it waits on and what comes next, its steps, the plan's
graph, its latest landing, its open question and its pull requests, with Stop and a comment for
the session working on it. A session you started yourself has neither. **Boards** lists every
mission, finished ones too, and every board outside one, and finds any of their pages by name.

Every page of a mission has the same **outline** at its left: its front page, its go page (the plan
you sign off), its landings (the finished work before a merge), its pictures and its questions, over
all its boards. **Earlier rounds**, in a round's header, lists them newest first with what you
answered, and a yellow button beside it leads back to the one that waits on you. A go page and a
landing have a **Show** button, which puts one part at a time on the whole screen for a colleague,
without what is between you and the agent.

Both sit under one top bar: a switch between the two, how many things need you, and how many
missions an agent is working on now. What needs you is a mission waiting on your answer or your
step, a question on a board outside any open mission, a session you started that stopped at a sign-in,
a usage limit or a question, a session that needs `/mission` again, and an agent left hanging for
you. On Flow a line under the bar says when merges are paused, and when the board cannot see which
sessions run.

A session no mission launched, a tab you started by hand or a background job, is known to the board
once a session watcher reports it. It needs you while a round it posted waits on you or its job is
blocked. A background job blocked with no process and tied to no mission has ended, and leaves 24
hours after its last activity; one waiting on a usage limit, a browser sign-in or a question it
still holds for you still needs you. The watcher is not part
of the board: it lives in your own agent config and posts a full list of its sessions to
`POST /api/sessions` every interval ([PROTOCOL.md](PROTOCOL.md), "The session routes"),
so any agent can have one. The board holds that list in memory only, a session's name
included, and never writes it to disk. Once a watcher has posted, two intervals with no
post and Flow says the board cannot see which sessions run, until the next one; a board with no
watcher says nothing.

A session started in the background, with nobody at its terminal, declares it with
`CLAUDE_BOARD_CLIENT=background`: its boards post and wait as ever, and open no tab, so
the round reaches you through its notification and the home page. `claude -p` and other
scripted runs are still refused.

Every board post names the session it came from, the shim's parent process id and that
process's start time, so a round left open by a session with no mission shows on Flow
with that session's name ([PROTOCOL.md](PROTOCOL.md), "`session: { pid, procStart }`").

### An example skill

[`skills/grill-example/SKILL.md`](skills/grill-example/SKILL.md) is a design-interview
skill that posts each round of open questions as a board, adapted from
[Matt Pocock's `grill-me`](https://github.com/mattpocock/skills/tree/main/skills/productivity).
It is not installed. `install.sh` copies the manual and nothing else, and the plugin's
`skills` override hides this directory from plugin discovery the same way it hides the
manual — so nothing here registers a `/grill-example` until you copy it yourself:

```sh
cp -r skills/grill-example ~/.claude/skills/                                  # from a clone
cp -r ~/Library/Application\ Support/claude-board-checkout/skills/grill-example \
      ~/.claude/skills/                                                       # from a plugin install
```

Worth reading before writing your own: it shows what a skill built on the board owns
(when a round goes up, what context rides with each question) and what it defers to the
manual (the call, the block kinds, the widgets), which is the split that keeps a caller
from drifting.

### Reading the board from your phone or another Mac

Off until you turn it on, and then through [Tailscale](https://tailscale.com)'s own forwarder: your
devices on your Tailscale network open this Mac's board over https, the daemon still listens on
this Mac alone, and nothing is on the internet. Each browser is signed in once by a link, and then
reads and answers as the browser on this Mac does, merges included. Read what that accepts in
[SECURITY.md](SECURITY.md#away-your-own-devices-over-tailscale) first.

1. In Tailscale's admin page, turn on MagicDNS and HTTPS certificates. **Rename this Mac there
   first if its name says anything**: the first certificate publishes the name, and your network's,
   for good.
2. From the clone, with the Mac's Tailscale name, its first part alone:
   ```sh
   npm run away -- on <name>
   ```
3. One link per browser. Send it to yourself, open it on the device within 10 minutes and tap
   **Sign this device in**:
   ```sh
   npm run away -- link            # or: link <board id>, to land on that board
   ```

The sign-in lasts while you use the board: 400 days past the last visit, on this Mac too. Changing
the token (the secret file) signs every browser out, a lost phone's with the rest.

`npm run away -- off` turns it off and takes the forwarder down; `npm run away -- status` says what
is set and what is published. The setting survives a reboot and a reinstall. A phone gets a layout of
its own: one column, controls sized for a finger.

### If a page says "this browser is not authorized"

Boards are served only to a browser claude-board has handed a credential to. The tab a
session opens is authorized automatically, and its URL carries no credential, so reload
and bookmark it freely. Any other browser (cleared cookies, another profile) gets a
page that prints the `authorize.mjs` command with the right absolute path for your
machine. It opens an authorized tab and touches nothing else. Add `--print` for a link
to paste elsewhere, or a board id to land on that board. On another device the page
asks for a fresh link instead, from `npm run away -- link`.

## How it works

- **A daemon** on `127.0.0.1:7391`, and nowhere else, always on under launchd, owns the browser surface
  for every session on the machine.
- **A stdio MCP server** per session hands boards to it and blocks on the answer,
  emitting progress notifications so the call is never idle-aborted. Claude Code
  backgrounds it after roughly two minutes, so your session stays interactive.
- **JSON is truth.** A board is a JSON document and the page is a pure function of it.
  An archived board double-clicked from Finder renders read-only with no daemon
  running, as long as its folder comes too: the page names the shared script and
  stylesheet beside it rather than carrying its own copy
  ([`examples/sample-board.html`](examples/sample-board.html) is one; `open` it from a
  clone). Re-rendering old boards after a design change is a loop over the store, not a
  migration.

Boards live outside this repository, under
`~/Library/Application Support/claude-board/` (override with `CLAUDE_BOARD_HOME`), so
review content is never committed.

## Uninstall

```sh
bash uninstall.sh
```

Removes the launchd job, its plist, the MCP registrations (Claude Code, Codex, and the
one key in OpenCode's config), the launcher bundle with its LaunchServices record, and
every copy of the manual and the track skill it installed, leaving a personal skill of the
same name. It names what it deliberately leaves: the store, the
secret, the away setting (turn away off first), the logs. Safe to run twice, and on a machine that never had it.
It also leaves the certificate `claude-board-sign`, if you made one: `security delete-identity -c claude-board-sign`
deletes it with its key.

From a plugin install with no clone around:
`bash ~/Library/Application\ Support/claude-board-checkout/uninstall.sh` (it removes
the checkout too, itself included), then `/plugin uninstall` and
`/plugin marketplace remove` take back what Claude Code holds.

One leftover no script can remove: the `claude-board` entry under
**Files and Folders** in System Settings. The bundle it refers to is gone, so it grants
nothing, but macOS offers no way to delete it programmatically.

## Development

```sh
npm run check      # the full suite, node only, no browser and no network
```

**Take a code change with `./install.sh`, never `launchctl kickstart`.** The daemon
runs a copy staged inside the launcher bundle, so a kickstart bounces it visibly while
it goes on running your old code. Reserve kickstart for reviving an unresponsive
daemon.

The interactive layer (drag-to-rank, click-to-comment, notifications, live hydration)
is verified by hand, not by the suite. [QUIRKS.md](QUIRKS.md) records every green check
that sat on top of a dead feature, and why the suite missed it.

The project-management docs live at the root, in the open: [QUIRKS.md](QUIRKS.md)
(tooling traps), [PROTOCOL.md](PROTOCOL.md) (the wire contract), [DESIGN.md](DESIGN.md)
(the reasoning behind [ADR.md](ADR.md)'s decisions), [CONTEXT.md](CONTEXT.md) (the
project's vocabulary) and `.agents/adr/` (one file per decision). Written for whoever
touches this code next, human or agent; read them before fighting a tool here.

## License

MIT. See [LICENSE](LICENSE).
