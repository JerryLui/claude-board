# CONTEXT — the words this project uses

**Board**: one page a human opens, reads and answers, owned by the session that posted it.
The unit the Boards view lists and the archive keeps. _Avoid_: page, form, review.

**Conversation**: one continuous stretch of Claude context, from a session's start or a `/clear` to
the next `/clear`. Invisible to the daemon and to the shim alike — the agent's own context is the
only place its boundary can be seen, which is why the agent declares it. _Avoid_: session, chat,
context.

**Thread**: the ordered set of boards belonging to one Conversation. A shim process owns one thread
per Conversation it serves, so a `/clear` ends a thread and the next post starts another; a thread's
project directory is bound once and never retargeted. _Avoid_: session, chain.

**Fresh**: of an `ask` call, that the agent has posted no board in this Conversation, so the call
opens a new Thread instead of pushing a Round. Declared, never inferred: nothing but the agent can
see a Conversation end. _Avoid_: new, first, reset.

**Round**: one post into a board, the unit a packet reports on, and the board's unit of layout.
Round 6 does not redeliver rounds 1-5. _Avoid_: turn, batch, post.

**Page**: a Round as the board shows it, one on screen at a time, reached from the Outline. Send
covers the page on screen alone, its check, its count of questions left and the answers it posts;
another unsent page keeps what was typed on it and sends from its own page. Not the `page` field,
which names a round a Go page or a Landing (Named round). _Avoid_: tab, screen, step.

**Named round**: a Round its post named a Go page or a Landing (`page` on a block), drawn by the
Page kit as one page with no card, frame or fold. A round with no name is only read as one, by what
it asks or how its title ends, and keeps the look it was posted in. _Avoid_: typed round, page round
(a Page board's).

**Go page**: the round that asks the person to sign off a plan before its build, marked with a blue
flag. A mission's go page is its newest. _Avoid_: plan, spec, proposal, brief.

**Landing**: the round that shows finished work before its merge, marked with a violet merge mark; a
later brief of the same work belongs to the landing before it. _Avoid_: brief (one round of a
landing), release, landing step (a Step).

**Page kit**: the one look of a Named round, held by the board: its colours, type, marks, copy
buttons and graph style, which a poster asks for by class names alone. _Avoid_: theme, template,
design system.

**Part**: a named stretch of a page, a stage's `data-part` or a block's title, that the Outline
lists under the open page and scrolls to. _Avoid_: section (a heading's, in a reference), anchor.

**Outline**: the list at the left of a board's page and a Front page of everything one Mission holds
over all its boards: its Front page, Go page, Landings, Pictures and questions, each round once. A
round that waits stands on its own in amber. It shrinks to icons, and on a narrow window it is a
drawer. A board of no Mission lists its own rounds. _Avoid_: sidebar, menu, table of contents, pager
(what it replaced).

**List of rounds**: every round of one Mission over all its boards, newest first, each with its day
and what was picked on it, opened by the button Earlier rounds in a round's header. _Avoid_: history,
timeline, outline (the list at the left, by what each page is).

**Way back**: the yellow button in a round's header to the round that waits: the one this tab last
left that is still owed, else the owed one that has waited longest. A return, so a Send after it goes
where it would have gone without the detour. _Avoid_: back (the browser's), next question.

**Show**: a Named round one step at a time over the whole screen, for someone beside the reader,
leaving out what is between the person and the agent. _Avoid_: present, slideshow, full size.

**Unsent answers**: the picks, notes, comments and pasted pictures made on a round and not sent,
kept by that browser until the round is sent or closed. No agent and no other browser sees them.
_Avoid_: draft (a document's), autosave.

**Awaited**: of a round, that the `ask` call which posted it is still blocked on it, so a submit
reaches a listening agent. The property behind three surfaces — the sendable badge, the Banner, and
the Boards view's count of rounds left on a board's line — until the round is sent, Abandoned, or
its wait ends. _Avoid_: waiting (of a round — a round is Awaited, a Board is Waiting), blocking,
live, pending, rounds left, outstanding.

**Waiting**: of a Board, that it holds at least one Awaited round still open, so an agent is
blocked on it. The board-level counterpart of Awaited, and the unit the Status item lists and
counts. Deliberately not Stranded: a board with a tab open in front of it is still Waiting, while
Stranded is the narrower thing a Banner fires on. _Avoid_: unanswered, pending, open, blocked.

**Lapsed**: of a round, that its wait deadline passed before an answer arrived, rather than the
round being answered. A lapsed round is no longer Awaited and is never resumed by a repeat post;
on a Mission's board a Hand-over makes it Reopened.
_Avoid_: expired, stale, dead.

**Answer watch**: a Claude Code session's background call on one Lapsed round, named by that
round's `timeout` result, which wakes the session once the round is Submitted, for up to a day.
The late answer it brings is acted on once, as that round's. _Avoid_: poll, background wait,
listener.

**Submitted**: of a round, that the reviewer sent their answers, which is the reader-facing
name for the round state the store calls `sent`. The one closed state a reader is told
about by name in the state label: Abandoned, Lapsed and never-Awaited rounds read alike there,
`open` where Send works on the round and `read-only` elsewhere (ADR 156). _Avoid_: sent (internal only), answered, completed, done.

**Abandoned**: of a round, that it was closed with nobody having answered it, because the
conversation that posted it declared itself over — the `fresh` flag on a later `ask`, or a direct
abandon. The second closed state told by name, and terminal for its conversation in a way Lapsed
is not: a lapsed round sits on a board that can still be posted to, while an abandoned one belongs
to a conversation that has moved on. A blocked `ask` on it is released at once and told `abandoned`
rather than left to the wall clock. A Send that arrives after is stored like a Lapsed round's and
the round becomes Submitted; it reaches an agent through `read`. On a Mission's board the state is
not final: a Hand-over makes the round Reopened, unless it was Declined. _Avoid_: cancelled, dropped, discarded, closed, expired
(that is Lapsed).

**Watcher**: an open board tab with a live stream to one board: its own, or its browser's shared
stream (ADR 144), registered there and beaten for. Counted per board and never per machine: a
reviewer sitting on another board's tab is not a watcher of this one.
_Avoid_: client, connection, viewer.

**Remote review**: answering boards from a second Mac's browser while the agent and the daemon
run on another, reached through an SSH tunnel to that Mac's loopback; the daemon itself never
listens beyond loopback. _Avoid_: remote access, LAN mode, network mode.

**Away**: the state in which the board also answers at this Mac's one Tailscale name, for the
owner's own devices on their Tailscale network; off until the owner turns it on. Remote review is
the SSH tunnel, between Macs only. _Avoid_: remote (that is Remote review), public, exposed, online.

**Away device**: a browser on another of the owner's devices that an Away link signed in. It can
do what a signed-in browser on the Mac can, and no more; two browsers on one phone are two.
_Avoid_: client, paired device, remote.

**Away link**: the one-use, ten-minute link, made on the Mac, that signs in one Away device.
A sign-in link is another thing: it signs nobody in to the board. _Avoid_: pairing code, invite,
sign-in link, handoff.

**Attended**: of a board, that a Watcher has it visible and focused, or had it focused within
the last two minutes, so a tab left open behind the terminal still counts as watched for a
short while. Reported by the tab, since a live stream proves only that a tab exists.
_Avoid_: active, foreground, in view.

**Suppressed**: of a fresh board's auto-open, skipped because some board — any board, any
project — already has a Watcher, so a new tab would steal focus from a reviewer already on
one. The Banner announces the board instead. _Avoid_: deferred (collides with deferred
answers), skipped, blocked.

**Stranded**: of a round, that it is not yet Announced while its board is not Attended, and
it is either Awaited or the first round of a Suppressed board, so nothing on screen is
telling the reviewer it is there. Covers the board with no tab and the board buried behind
three windows alike, and it is what a Banner fires on. _Avoid_: orphaned, unattended, unseen.

**Announced**: of a round, that a Banner has been raised for it. Permanent for the life of the
round, with one exception: amending the round while its board is unattended un-announces it, so
it may be Announced again for the content that changed (amending it while the board is Attended
does not). Short of that, returning to the board takes the Banner off the screen without
un-announcing the round, so an unamended round is Announced at most once and no glance can buy it
a second Banner. _Avoid_: notified, alerted, signalled.

**Banner**: the native macOS notification the daemon raises for a Stranded round, naming the
project and carrying its board so that clicking it lands there. The only notification this
product raises *about a round*; the Missions notification is about missions. _Avoid_: alert, toast, notification
(unqualified) — also collides with macOS's own banner/alert distinction.

**Banner level**: the four-step setting saying when a Stranded round earns its Banner — Off,
on when no board is Attended, on when this board is not Attended (the default, and today's
rule), always on. Strictly monotone, each step bannering in more cases than the last, and it
replaces the binary notifyRounds toggle; Off alone is absolute (ADR 106), and silences the
Missions notification too, which every On level lets through. _Avoid_:
notification level, alert mode, notifyRounds (the superseded key).

**Block**: the atomic piece of a board — markdown, code, mermaid, html, compare, strip, or question.
Everything a board shows is one, drawn as a titled card, save in a Named round and for the question on
a Question page. _Avoid_: section, element, card (the
look, not the thing).

**Card fields**: the optional title, status chip, one-line summary and folded details any Block
may carry, a question only the details; absent when not sent, so a stored board is unchanged.
_Avoid_: metadata, header fields.

**Card head**: the row every Block's card opens with, its title (the Card fields' title, a
question's prompt, or a markdown block's opening heading), the Comment button of a Stage or a diagram
standing alone, and its status chip at the right edge.
Chrome, never a comment target, and never a type caption. _Avoid_: caption, kicker, label.

**Content block**: a block that renders material of its own — `markdown`, `code`, `mermaid`,
`html`. Everything a reviewer reads sits in one. _Avoid_: artifact block, context block
(`context` is a field on a question, not a kind).

**Wrapper block**: a block that renders no content of its own, only structure around blocks
that do — `question`, `compare` and `strip`. Chrome as far as commenting goes: never Commentable itself,
though a rendered block nested inside it still is. _Avoid_: container, layout block.

**Strip**: a top-level block of screenshots, drawn as a Viewer, each Shot's before Stage one click
away and its note folded. _Avoid_: gallery, evidence page.

**Shot**: one screen in a Strip — a title, an optional note, an optional Thumbnail, an after Stage
and, on a changed screen, a before Stage. A comment on either Stage names its Shot. _Avoid_:
screenshot (the image inside), frame.

**Viewer**: how a Strip draws: one Shot's after Stage at a time at the card's full width and whole,
in one bar above it, in view while any of the Strip is, previous and next buttons that wrap with an
`n of N` count and the Jump row; the arrow keys while focus is inside it. Never a tab on the board,
which is a Watcher. _Avoid_: carousel, slider, lightbox.

**Jump row**: the row in a Viewer's bar, one entry per Shot in order, each its Thumbnail or else a
numbered chip, on a phone the number alone, the current one marked; a click opens that Shot. An
entry is ticked once its Shot was opened in this tab and counts the comments on its after and
before. _Avoid_: filmstrip, thumbnails (the pictures in it).

**Thumbnail**: the small picture of a Shot in the Jump row, the Shot's `thumb`: a PNG or JPEG the
poster sends, at most 320px wide, 640px tall and 32 KiB, since the board cannot picture a Stage
itself.
_Avoid_: preview (an option's), poster image.

**Explainer**: the one to three sentences a question carries under its prompt, on the card's full
row above the options and the context, saying what is being decided and what it changes — markdown by value in the question's
`explainer` field, the agent's words, never the reviewer's. _Avoid_: description (an option's),
context (what the reviewer looks up), note (the reviewer's).

**Context**: what a question carries beside its options for the reviewer to look up — the
section under discussion, the code it constrains, a diagram — each item one of the question's
Pictures on a Question page, and one panel of plain prose, items in posted order, in a go page's or
a landing's flow. _Avoid_: context block (see
Content block), attachment, sidebar.

**Question page**: how a round that asks and is no go page or landing reads: its other blocks
first, then one question at a time with its Pictures beside it (on a narrow window between what is
asked and its options), and a bar on top with a step per question. _Avoid_: wizard, slide.

**Picture**: something to look at, known by its name: beside a question, one at a time, a Context
item, an option's own block or preview, or Today; and in the Outline, every graph, Strip screen,
option, comparison side, titled stage and named figure of the Mission, a press on which shows it wherever it is.
_Avoid_: tab, preview.

**Today**: a question's picture of how the thing asked about looks now, the question's `today`
field; never an option. _Avoid_: before (a Strip's or a comparison's), current design.

**Fold**: a prose item clipped at about a dozen lines under a fade, opened in place by Show
the rest — per item, decided by a count of its source. A Stage folds too, past 600px: it scrolls
inside at that height, and Show full height under the frame opens it in place. Nothing folds in a
Question page's pane, which a Stage fills and scrolls in, nor does a Named round's own text; and no
Stage folds in a Named round, a Page board, a Strip or an option's card. A code excerpt keeps its own
scroll box, and a diagram does not fold. _Avoid_: collapse, truncate, clamp.

**Commentable**: carrying the comment control and the click-to-anchor gesture — only the
rendered content kinds, `mermaid` and `html`, wherever they appear; `markdown` and `code` never
are. Kind is necessary, not sufficient: the round it sits on has to still be listening, so a page
board nobody is waiting on (ADR.md entry 46) and any round already sent (entry 101) carry none of
it either. _Avoid_: annotatable, pinnable, anchorable.

**Comment mode**: the state in which a press in a Stage or a diagram picks what to comment on instead of
using it; answers work as ever. One Comment button turns it on and off, above each Stage or diagram, or
in the header of a Named round or a Page board. _Avoid_: annotate mode, comment toggle (the header's
button alone).

**Comment box**: where a comment is written, over the Stage beside the element it is about, which it
names by that element's own words and its section; Bigger part in it steps out to what is around. That
element is what was pressed, never a Part, which a builder names. _Avoid_: composer, form (the code's
word), popover, bubble.

**Stage**: an `html` block rendered in a sandboxed iframe, carrying its markup either by value
(a hand-mocked UI preview) or by a path-only reference to a rendered file on disk. _Avoid_:
preview, mock, iframe.

**Page board**: a Board whose blocks are one `html` block and nothing else, rendering that stage at
viewport size under the board header instead of in the content column. A Named round is never one.
_Avoid_: fullpage board, artifact board, embed.

**Band**: the space a board's floating chrome occupies over a Stage — the header at the top, the
comment panel at the bottom. _Avoid_: clearance, safe area, gutter, offset, the 96px.

**Top strip**: the header as a reader meets it, the bar across the top of every board page
holding the title (the round's on screen, the board's where the round has none; the tab's too) and the
controls, solid over what scrolls under it; a Question page's scrolls away with the page. Over a Page board it floats: scrolled, it condenses to the Pill, it takes clicks on its
title and controls alone, a click on its empty part reaching the page under it, and it leaves
while the mock shows its own full-size view. A Named round's has a ⋯ button for the board's ids, the
round and Download round. On a phone (560px wide and under) it is the Phone header instead. _Avoid_: toolbar, nav, top bar.

**Phone header**: the top strip at 560px wide and under: one row that stays, the mark, the title over
the State line, and a ⋯ button holding the strip's controls and the board's ids. Over a Page board the
title slides away as the artifact scrolls and the buttons float. The Top bar turns into one the same
way, its tabs in the title's place. _Avoid_: mobile nav, hamburger.

**State line**: the line under a phone header's title saying the number of the round in view and its
state, the deadline while it is awaited; a Named round's stands in ⋯. _Avoid_: subtitle, round badge.

**Pill**: a Page board's header once it condenses while scrolling — the mark, the comment toggle, Download
round's icon, the theme control and the state label, in that order, on a floating
centred band. Also names the unanswered-count chip elsewhere in this codebase, a collision left
unresolved. _Avoid_: capsule, chip, bar, collapse, minimize, shrink.

**Full size**: a question's Pictures, a Strip's Shots, or a Stage or diagram that stands alone, over
the whole window, one at a time, with the names of the others, the parts of the one in view, Pick and
comments. The same elements as on the page, never a copy. _Avoid_: lens, overlay, lightbox, viewer.

**Pull-out**: the always-visible control in the top-right corner of a Stage or a diagram, its way to
Full size. A Page board, a Named round's own Stage and a Picture beside its question have none.
_Avoid_: expand pill, expand button, pop-out, corner button.

**Packet**: what `ask` returns when a round closes — the round's answers, its comments, and a
status. _Avoid_: response, result, reply.

**Anchor**: the address a comment is attached to, naming a block and optionally an element
inside it — a node in a stage's markup or a node in a diagram, the only two things that are
Commentable. _Avoid_: pin, target, selector.

**Tray**: the floating panel an awaited page board shows over the Stage: the queued comments and the
send controls. A comment is written in the Comment box, not in it. _Avoid_: panel (generic), drawer (the
Outline's on a narrow window), dock.

**Reference**: a pointer a block carries instead of its content, resolved and snapshotted at
post time. The agent supplies references and question text; it never drafts the content being
rendered. _Avoid_: link, include, embed.

**Refused**: of a post or an amend, that the daemon answered it 400 and stored nothing, rendered nothing and pushed nothing, so the caller re-posts; a reference that fails to resolve and a diagram that does not parse each refuse the whole post, one message per failure. _Avoid_: rejected, failed, errored, dropped.

**Fallback**: the non-board path a command takes when the board is unreachable — always
announced, never silent, and degraded rather than equivalent: it promises a path exists, not
the same experience. _Avoid_: offline mode, graceful degradation.

**Interval**: one timed stretch the timer is counting down, either a **work interval** or a
**break interval**. The unit the notification fires at the end of. _Avoid_: pomodoro, session,
sprint, block.

**Cycle**: the run of `N` work intervals whose last break is a long one. Resets after each long
break and at each Rollover. _Avoid_: round (that is a board's unit), set, series.

**Pomodoro day**: the span the Cycle is counted over — 05:00 local to 05:00 local, not midnight
to midnight, so a session running past midnight still belongs to the day it started on.
_Avoid_: day, date, calendar day.

**Rollover**: the Pomodoro day changing, which ends the whole loop — Timer gone, Cycle back to
zero. Observed lazily, by whichever read or write next touches the document, never fired by a
scheduler. _Avoid_: reset (that is the user's control), nightly reset, cron, midnight reset.

**Unattended session**: a Claude Code session nobody is sitting in front of — a cron keepalive,
anything scripted. It declares itself, since nothing in a session's own shape reveals it, and
the session-start hook then leaves the Timer alone. _Avoid_: headless, print mode, bot, `-p`.

**Timer**: the daemon's single global clock — one per machine, never per Thread. It is running,
paused, or absent; there is no third timer anywhere. _Avoid_: pomodoro, countdown, clock.

**Status item**: the macOS menu bar surface — the Timer's phase, and its remaining time only while
it is running. A pure client: it holds no Timer, no settings and no notification of its own, and it
is a second process of the same bundle, never a second app. _Avoid_: menu bar app, menulet, tray
icon, systray.

**Popover**: the panel a click on the Status item opens — the Timer's phase and controls, the Boards
waiting for an answer, one row counting the Missions that need you and those working (it opens Flow,
and is absent while both are zero), and a way through to settings. It carries no state of its own:
every row is a snapshot of the daemon taken when it opened. _Avoid_: menu, dropdown, panel, window.

**Cue**: the sound a boundary's notification carries, chosen per phase — the name of one of the
sounds macOS ships, or `None`. It rides on the notification rather than being played beside it,
so anything that silences the notification silences the cue too. _Avoid_: sound, alert, chime,
notification sound.

**Forward**: the control that ends the current interval now — the boundary happening early, taking
the exact advance rule a natural end takes (credit and long-break cadence intact), silently. A
forward preserves paused, landing at the start of the next phase with that phase's full duration
still to run (ADR 82); against no timer it is a no-op. _Avoid_: skip, next, advance.

**Restart**: the control that starts the current interval over — a fresh full-length interval read
from the current settings, phase and cycle untouched. Same edge rules as Forward: silent, preserves
paused, no-op when idle. _Avoid_: reset (that ends the whole loop), redo, replay.

**Master switch**: the one setting that makes the whole pomodoro feature optional, off by default
(ADR 105). On, the loop and its surfaces exist; off, none of them render and the Timer is gone —
off is absence, never a dimmed surface, and flipping it off ends the loop the way a Rollover does.
_Avoid_: enable flag, feature flag, kill switch, toggle (every checkbox is one).

**Board glyph**: the Status item's off-state mark, holding the item's place while the Master switch
is off (ADR 103) — the brand mark's square and rows redrawn as line art, square like the 32 × 32
favicon it echoes, never a portrait rect. _Avoid_: off icon, placeholder icon, app icon.

## Missions

**Mission**: one piece of work across all its sessions, its grill, direct and landing alike,
keyed by a short name such as a spec's descriptor (`FRONT_AGENT`). Its record holds work names,
phases, links and closing summaries, never case content, and is written by whichever agent works
on it. _Avoid_: task, job, ticket, project, session (a Mission outlives several).

**Hand-over**: the moment a Mission's next session is bound in place of its last: a takeover
landing, a join after the bound session went, left or was replaced, or the bound session joining
again after a `/clear`. The rounds the last session left unsent become the new session's, and
so do the rounds of an earlier session that left, where no join was handed them.
_Avoid_: handoff (that is the record's note for the next session), transfer, takeover (one of
its three causes).

**Reopened**: of a round, that a Hand-over put it back to waiting in place: the same number,
blocks and comments, Awaited again on a fresh 50-minute wait, its answer the new session's. It
stays the new session's, so it is Reopened again at each later Hand-over until Submitted or
Declined. _Avoid_: resumed, re-asked, revived.

**Declined**: of a Reopened round, that its new session closed it by number (`mission close`)
because the question no longer stands. It reads as Abandoned, and no Hand-over reopens it.
_Avoid_: rejected, dismissed, closed.

**Ledger**: every Mission the board holds, beside its boards and read live by Flow, Boards and the
Master Chief. The board's status half, as boards are its decision half. _Avoid_: tracker, status
board, queue.

**Master Chief**: the one long-lived agent session a person talks to instead of each session:
it launches the sessions, reads the Ledger, and relays Orders and answers to them. It lives
outside this repo; the board knows it only by the calls it makes. _Avoid_: front agent,
orchestrator, lead.

**Background session**: a session the Master Chief started with nobody at its terminal, declared
by `CLAUDE_BOARD_CLIENT=background`: it posts boards and opens no tab, since its human answers on
the board. Unlike an Unattended session, which must not post at all. _Avoid_: headless (that is
the refusal), detached, bot.

**Boards view**: the list of every Mission, finished ones too, a line each however many boards it
links, and of every board outside one, at `/boards`, in five groups: Waiting on you, Open missions,
Finished missions, Retired missions, Boards outside a mission. Its search finds a Mission, a Go page or a Landing by
name, and what was asked, answered or commented. A Mission has ended here exactly when Flow leaves
it out, finished or, without a release, retired, unless an agent still waits on a question of its board. _Avoid_: index, index page, archive.

**Top bar**: the board page's own header on Flow, the Boards view and a Front page: the switch
between Flow and Boards, how many things are on the person, and how many Missions an agent works on
now. On a phone it is a Phone header. _Avoid_: nav bar, header (unqualified: a board page has its
own).

**Front page**: one Mission's own page (`/track/<key>/front`), a board or not: what it is, what it
waits on and what comes next, its Steps or its Marks, the first graph of its Go page, its latest
Landing, its open question and its pull requests; then what its session takes, Stop, a comment and
Check again. Opening a Mission (`/track/<key>`) goes to the round that has waited longest on the
person, else here. _Avoid_: track page (what it replaced), home page, mission page, detail page.

**Mission state**: where a Mission stands, derived on every read: needs you, working, waiting,
parked, stalled or released. Between merge and Released a Mission is working, or needs you while a
release step waits on the person. Needs you is any linked board whose newest round is still open and
asks the person a question or was posted Awaited, a Lapsed one included, or holding such a round a
hand-over reopened, behind a later round or not, or a Step of the person's waiting by its link (see
Step), which holds no launch slot; waiting is the Mission waiting on something else (a check,
another PR, a Queued launch). A parked Mission, its session ended on purpose while its work waits (a
spin-down, the person's hold, a date, another PR), parked as that session's last act, reads parked,
with what it waits for, or needs you while a round it left waits on the person; it never reads
stalled. A Step not done is open work: the Master Chief retires no Mission holding one, and the
board lists and keeps one a person retired. A Hand-started work reads needs you while a round of its
waits on the person, else its stored state while its session runs, working in place of waiting while
Agents or commands that session started still run, as on any Mission; parked, never stalled, once
that session has ended or, working, gone silent with a Step left; released, and off Flow, once no
Step is left, whatever its session does. _Avoid_: status (collides with the Packet's), phase (grill,
direct or landing), landed (the name before Released).

**Released**: of a Mission, that every release step after its merge is walked: each deploy,
infra apply, one-time script, secret, switch or production check that puts the change in
production or proves it there. A Mission with none is Released at its merge. _Avoid_: landed
(that is the merge), shipped, done, deployed.

**Retired**: of a Mission, that it carries a retired time: it asks nothing, never needs you or
Stalled, and waits, said to be retired, while a PR on it is open (neither merged nor closed) or a
release step waits or a Step is not done, else Flow leaves it out and the Boards view lists it as
finished; its record is deleted 30 days after, unless a Step is not done, which keeps it past them.
Nothing in the board retires a Mission, and nothing retires a Hand-started work: its record is
deleted 30 days after its last Step was done (a merge Step's when the board first saw the merge),
once every Step is, whether its session still runs or not. _Avoid_: archived, closed, done (Released
is the end of its work).

**Live**: of a Mission's session, that it holds the Mission: bound or reserved, its Mission has
not recorded its end, and its process is not gone. Only one session is Live per Mission, and only
a Live one has a Stop. A Hand-started work's Live session holds no launch slot. _Avoid_: alive,
running, active, open.

**Stalled**: of a Mission, that its session's process is gone, no process bound its launch
within five minutes, or it has been working and silent fifteen minutes: no heartbeat, and no session
watcher snapshot listing it. A silent session whose process lives is Stalled and still Live. _Avoid_: dead, hung (a Hung call is one call), crashed, stale.

**Hung call**: one tool call of a session's background agent left open past its bound, which the
session's agent watch wrote to its Mission's `hangs`, recovered or left for the person. One left for
the person, and not moved on from, is an entry in On you and a `Hung:` line on the Mission's Front
page; a recovered one shows nowhere. Defined in claude-config's glossary (`~/.claude/CONTEXT.md`).
_Avoid_: stall, stuck call.

**Queued**: of a Mission, that its launch waits for a slot, past ten sessions working or fourteen
alive, a mission the PM's own tab holds counting toward neither; folded with the waiting ones on
Flow, launched by the Master Chief when one frees. _Avoid_: pending, backlog, deferred.

**Action**: the answer a `single` question names in its `action` field, `fire` or `merge`, its yes
being option 0. It is answered on its round alone; a view's Answer button opens that
round at its top. A Fire's yes records the Fire on the Mission, save in a round whose answers carry a
note or which holds a comment: its session answers those first and records the Fire itself. _Avoid_:
shortcut, quick answer, command.

**Order**: a Stop or a comment sent from a Mission's Front page, for the Master Chief to carry to
the Live session and mark relayed. A request, never a signal: the board ends no process. A
Hand-started session or work takes none: it is the person's own tab, which the Master Chief passes
by. _Avoid_: command, signal, message, kill.

**Relayed**: of a round, answered by the Master Chief on the person's own words, carried verbatim
with the answer, rather than by a Send on the page. _Avoid_: forwarded, proxied, approved.

**Hand-started session**: an agent session no Mission launched, a tab the person started by hand or
a background job, reported by the Session watcher and held only in the daemon's memory: its name
shows while it runs and is never stored, save a session that sets a Track: from that write it holds
a Hand-started work, and is that work's line, never one of its own, while that work is on Flow. It
is on the person while a round it posted waits on them or it is blocked at what they clear (a usage
limit, a browser sign-in or a question); else a line on Flow saying it was started by hand, its
folder, and that it is at work, by its own turn or by agents or commands it started, or how long it
has been idle. A background job with no process leaves 24 hours after its last activity, whatever it
is blocked on or tied to, while a question it asked stays on the person until answered, unless it read
Ended; until then it
reads Ended when it is tied to no Mission and blocked on nothing the person clears. It has no page, takes no
Order and counts toward no launch cap. A session a Mission holds is that Mission's, never one of
these, nor is a blocked background job left by a session whose every Mission is Released or held by
another session. `tabs` on the wire. _Avoid_: tab card, tab (unqualified: a browser tab), orphan,
hand mission.

**Hand-started work**: a Mission a session no Mission launched stored with its first Track write, on
a key with no record, while the Session watcher lists that session: the record takes the key the
write names, a hand-started mark, that session bound as a Mission's is, and the boards it posted
that no Mission holds, which hold it from then. Its Track is never empty. Parked, never Stalled;
once its last Step is done its session is bound to it no longer and may start another work, and once
no round of its waits on the person either it is released and off Flow, its session a Hand-started
session again; a Step reopened or added binds that session back, until the session sets another
work's Track or joins a Mission, when the work gives it up as a leave does and a Step reopened later
parks it; its record deleted 30 days after that last Step (see Retired). Its session holds no launch
slot and it takes no Order. A launch on its key clears the mark and makes it the Master Chief's.
_Avoid_: hand mission, adopted mission, tab mission.

**Track**: a Mission's landing steps, in order: at most 20 Steps on its record, set and moved by any
session through the track skill's command (`bin/track.mjs`), which shows it too; the browser only
reads it, save Done beside a Step's link in On you, which ticks that Step. Its current Step is the
first not done. Set at a grill's close from the spec's Runbook when that holds two or more landing
steps; the build's own stages are not Steps. _Avoid_: stage (a rendered mock), strip (the screenshot
viewer), runbook (the spec's section it is set from), pipeline, plan.

**Step**: one landing step of a Track: its kind (merge, apply, deploy, script, click or check),
its holder, who moves it (the person, an agent, the clock or other work), its state (done, now,
waiting or to come; now only marks that an agent is on it), and optionally a PR, a reason and
what it waits on: a Step of this or another Mission, a date, or free text; a Step the person
holds stored waiting may carry its link (`open`), the https page where the person does it. A merge
Step naming a PR reads done once the Session watcher's facts show the PR merged, whatever a session
writes. A wait naming a Step that does not exist, or one that loops back to itself, reads broken
link and is never refused. A Step reads on the person, yellow, only while there is something to
open: a round of its Mission waiting on the person while it is the person's current Step, or its
link, wherever it sits; a retired Mission's never. The person's current Step with neither reads
the session: Agent preparing it while busy, or what still runs ("3 agents at work") once its turn is
over with agents or commands of its own running, Queued, Agent idle while open, else No agent on it.
A retired Mission's current Step reads No agent on it whoever holds it. Every later Step is grey
whoever holds it. _Avoid_: stage, task, phase (grill, direct or landing),
milestone.

**Track bar**: a Track drawn as stops, each its kind's icon, the current one larger, its holder and
state told apart by icon, fill and a dashed edge, never by colour alone; one vocabulary on Flow and
the Front page, each reading a Step the same off the Session watcher's snapshot. On Flow, done Steps
fold to a stack of green circles carrying their count, which a click or the keyboard opens in place,
and later ones past the line's room to a count. _Avoid_: progress bar, stepper, strip, segment bar.

**Marks** (of a Mission): Questions, Go page, Build and Landing, how far a Mission with no Track is,
read from its stored phase and its rounds; one that began at its build has the last two. _Avoid_:
steps (a Track's), stages, phases.

**Flow**: the board's home page (`/`): On you, then "Moving without you", a line for every other
open Mission and Hand-started session, with its Track bar or its Marks, an arrow from a Step to each
Step of another Mission that waits on it, a dashed line for Steps waiting on the same free text, and
links to its Go page and latest Landing; then the waiting, parked and stalled Missions, each folded
under its count. A Released Mission is not on it. _Avoid_: graph, dependency map, gantt, overview,
Missions view (what it replaced), dashboard.

**On you**: everything only the person can move, an entry each with the button that moves it: a
Mission that needs them, a session that needs `/mission` again, a Hung call left for them, a
Hand-started session stopped at what they clear, and a question on a board of no open Mission. Flow
opens on it and the Top bar counts it. _Avoid_: inbox, to-do, needs you (a Mission state, one kind
of entry).

**Session watcher**: the process outside the board that posts the running sessions to the daemon
every interval; the board reads no agent's folder itself. Two missed intervals read it down, and
Flow says so. _Avoid_: scanner, poller, sessions daemon.

**Missions notification**: the one native notification for a batch of Missions turning needs you,
stalled or released within a minute, naming the work or counting it. Silent at the daemon's start,
and silenced by the Banner level's Off. _Avoid_: Banner (that is a round's), mission alert.
