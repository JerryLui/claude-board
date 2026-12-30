# Changelog

## Unreleased

- **See what you answered earlier, and get back to the question you left (ADR 189)**: a button in a round's
  header, `Earlier rounds`, opens a list of every round of the work, over all its boards, newest first, each
  with its day and what you picked. Beside it, on any round but the one that waits on you, a yellow button
  leads back to the question you were on, with what you had picked and written there; Send then goes where it
  would have gone. While a tab alone holds something you have not sent, a round of another board opens in a
  new tab.
- **Arrows on Flow take the short way (ADR 190)**: an arrow leaves and enters a stop on the side that
  faces the other one, and is one straight line where no stop and no line of words stands between, up and
  down alike. Before, every arrow went over the top of both stops.
- **An update can keep the app's access to Documents (ADR 188)**: make the certificate `claude-board-sign`
  once (`INSTALL.md`), and the installer signs the app with it, so macOS sees the same app after each
  update and has nothing to ask. Where it cannot sign with it in two minutes, the install stops and the board
  keeps running. A Mac without the certificate installs as before.
- **A day with its reason after it reads as every other day**: a mission that waits on
  `2026-12-30, because the cap resets` shows `30 Dec, because the cap resets` on Flow and its front page. Only
  a day on its own did before.
- **After Discuss in chat, what is still open comes back as the next round**: the session talks it through
  with you first, from the answers you had filled in. Before, it posted no more boards that session.
- **A signed-in phone opens the board at its own address (ADR 187)**: in Safari, `/` typed while the tab
  showed another site, or a tab brought back, said the device was not signed in. It opens now, as `/flow`,
  `/boards` and a mission's front page do. A page opened so takes no click in its first second, so another
  site cannot bait one.
- **On a phone, Next opens the step after it at the top of the page**, one with pictures too, and a page's
  last button stands clear of the browser's bar at the foot.
- **Comment on one part of a mock, right where it stands (ADR 186)**: one Comment button above each mock
  and diagram, or at the top of a go page, a landing and a page that is one mock, in place of the button
  at each mock that always meant the whole. With it on, a click takes exactly what is under it and a
  small box opens beside it, named by its section, so the page stays where it is; Bigger part steps out
  to what is around, and an empty spot is the whole mock. A number beside the part's first line opens
  its comment again. An icon with no words is named by its label. Answers work while it is on. The
  session reads the part's name as `part` on the comment. Comments sent before read as they did.
- **A mission's card opens the page that waits at its top (ADR 183)**: the card, its Answer button and
  the front page's open question no longer jump to the Merge or Start question, so the page is read
  first.
- **Flow is the home page, and the Missions page goes (ADR 176)**: `/` opens on On you, an entry for
  each thing only you can move with the button that moves it: a mission waiting on you, a session you
  started that stopped at a sign-in, a usage limit or a question, a question on a board of no
  mission, a session that needs `/mission` again, and a call an agent left hanging. Then a line for
  every other open mission, with its steps or, without steps, four marks (Questions, Go page, Build,
  Landing), and links to its go page and latest landing; then the waiting, parked and stalled ones,
  folded. The top bar holds the switch to Boards, what is on you and how many missions an agent works
  on. Fire and Merge are pressed on their round alone, and a session you started yourself takes no
  Stop and no comment: `POST /api/session/:id/order` and its `ack` are gone.
- **A mission has a front page, and opening one goes to what waits (ADR 177)**: `/track/<key>` leads to
  the round that has waited longest on you, else to `/track/<key>/front`: what the mission is, waits
  on and does next, its steps or phase, its plan's first graph, its latest landing, its pull requests
  and its open question, with Stop, a comment and Check again. The track page is gone.
- **An outline beside the page replaces the round numbers and the side arrows (ADR 173)**: a mission's
  front page, go page, landings, pictures and questions, over all its boards, what waits on you in
  amber. It shrinks to icons, and is a drawer under 1000px. A picture's name shows that picture, from
  whichever board holds it. The arrow keys no longer move between rounds.
- **A round of questions shows one at a time (ADR 174)**, its pictures beside it by name, under a bar
  with a step per question and Send. Older rounds read the same way. A question takes `today`, an
  html block of how the thing asked about looks now.
- **Send says on the button you pressed that it is sending, then that it went, or that it did not**, with the reason
  in the bar and all you picked and wrote kept. It was a small grey line beside a dimmed "Send 1 of 1", and on a go page
  or a landing the bar went away without a word. A note alone answers a round's only question, so one press sends it.
  An option or a Send takes no press before the page's script is there to hear it.
- **Send at the foot of the last question, and a part read first that reads as a page (ADR 185)**: the
  last question's button is the bar's Send, no longer a Next that takes no press. What stands before
  the questions opens on a large heading and one line, shows its drawings at the page's width with
  text you can read, what is decided as numbered lines, and the rest in closed rows. Older rounds
  read the same way. The manual says how to write that part.
- **What you have not sent stays in your browser (ADR 175)**: picks, notes, comments and pasted
  pictures come back after a reload, a closed tab or a visit to another board, until the round is
  sent or 30 days have passed. Send and Discuss go back to where you opened the round from.
- **A post can name its round a go page or a landing (ADR 170, 171)**: `page: 'go'` or `'landing'` on
  a block. Such a round is drawn as one page, with no card, frame or fold, by a kit the board holds:
  its poster sends plain HTML with the kit's class names (`PROTOCOL.md`, "The page kit").
- **A landing opens on what needs an answer (ADR 184)**: the page kit has closed rows, `row`, and
  tabs, `data-tab`, for everything else, and a landing's strip after its merge question is such a row
  by itself. The outline, a picture's address and a press on a comment's name open what they point
  into; Show and a saved file hold every part. A page posted before draws as it did.
- **Show (ADR 179)**: a button on a go page and a landing that puts one part at a time on the whole
  screen for a colleague, leaving out the questions and what only you can clear. The arrow keys step,
  `T` adds how it is built, Escape goes back.
- **A restarted board answers at once**: the daemon listens first and then reads the stored boards, a
  file at a time, where it read all of them before it took a request. Flow, Boards and search wait for
  that read; a board opens during it.
- **Full size (ADR 181)**: a question's pictures, or a strip's screens, open together over the whole
  window, with their names, their parts, Pick and comments; Escape returns to the same place.
- **Boards lists every mission, finished ones too (ADR 178)**, a line each, then the boards of no
  mission, and its search finds a mission, a go page or a landing by name. `GET /api/search` answers
  the kinds `go`, `landing`, `round` and `comment` too.
- **A saved go page or landing reads as its page (ADR 180)**, its graphs drawn in the file, and a saved
  board opens under the outline of its own rounds. A round's file opens in the theme it was saved in
  and prints light.
- **A session whose agents or commands still run reads as worked on (ADR 182)**: a session watcher may
  send `running: { agents, commands }`, and the views say what runs in place of an idle agent. A
  board older than the field refuses it, so update the board first.
- **No bar stands over text (ADR 40)**: a board's header and its send bar have a solid ground, on a phone
  one row that stays, and only an artifact that fills the window still condenses its header into the
  pill. With comment mode on, the Tab key reaches what a pointer can comment on.
- **Smaller things**: every code block, code fence and command has a copy button, the "not authorized"
  page's too; a strip's buttons and jump row stay in view, and a phone shows the same viewer; a
  picture stands in one box, not two; a tab whose stream worker never starts opens a stream of its
  own within two seconds. Take all of the above with `./install.sh`, for the manual's new rules.
- **A round can name its mission (ADR 169)**: `ask` takes an optional `mission`, a mission's key,
  and links the round's board to that mission, so a brief posted by a stand-in poster, a process
  that is not the mission's own session, shows on the mission's card, with its merge or fire
  question, and on the PM's waiting list. A post naming a key that is malformed, that no mission
  is stored under, or that names a mission other than the one its session is bound to is refused,
  naming the key, and writes nothing, as is one naming a mission whose session's binding cannot
  be read; a post no longer makes a mission of its own. A round naming another mission than its
  board's is told to ask with `fresh` for a board of its own. A session naming
  the mission it is bound to posts on that mission's one board. Restart the daemon to take it, and
  run `./install.sh` for the manual's `mission` line.
- **A board post repeated after its timeout gets the board the first post made**: a thread's
  first post repeated from the same session and folder with the same title, blocks and wait is
  answered with the first one's board while its round is open, its wait live and its content
  unchanged, so a daemon that hung and then ran both no longer makes a second board and tab. A
  post naming no session, or `fresh`, still makes its own. A post naming its thread and no folder
  is matched in the thread's folder. The shim's timeout message says to call
  again only for a post that can be repeated, and otherwise where to look for the board, saying a
  call makes a second board only where the daemon cannot match it: a post naming no session, or
  one from a one-shot poster (`CLAUDE_BOARD_ONE_SHOT=1`), whose next post is a new process. Restart
  the daemon to take it.
- **A hand-edited board with a null option opens, search reads only changed board files, and
  the Boards list's rows are built once per change**: a stored board's options that are not
  objects are dropped where the file is read, so its page, search and a later post no longer
  fail on it. `GET /api/search` reads the board summaries, which now carry each question's
  prompt and answer, so a repeated search over an unchanged store reads no board file. The
  Boards list's rows are kept per filter and built again only once a board changes or a wait
  lapses.
- **Flow turns yellow only when you can act, and a click opens the thing to do (ADR 168)**: a
  step reads as on you only while there is something to open, a round of its work's boards
  waiting on your answer or a link its session gave with the step (`track step <key> <id>
  waiting --open <url> [reason...]`, and `open` in a `track set`). Each yellow stop, its button
  and its row in "On you now" open that round or that link, labelled Board, GitHub or Link; a
  link's row carries Done, which ticks the step and every open view follows. A tracked work with
  a round waiting on you is in "On you now" whoever holds its next step. Waiting works lead the
  map on a yellow line, and every other click on a line opens the work's board. Blue means an
  agent is really working; an idle, ended, parked or silent one reads grey in a box of its own,
  "Nobody on it", whose rows open the track page. Done steps fold to a stack of green circles,
  opened in place, and later steps past the window's room fold into "+N", so the map no longer
  scrolls sideways at 1000px. A work whose step waits by its link alone is in Needs you on
  Missions and notifies as an open round does. A round's page redraws its track bar after a send
  and after a step moves, without a reload. Run `./install.sh` for the `track` skill's link
  rules, and restart the daemon to take it.
- **A work's landing steps, on its card, its round's page, a track page and a Flow tab (ADR 165,
  166, 167)**: a session sets a work's track, its landing steps in order, at its grill's close and
  moves each step as it moves, through the new `track` skill and its command, `bin/track.mjs`,
  which also shows the track. A card is its name line, its title, the track bar, a stop a step
  with the current one larger and the rest past its room counted, and one line, the current
  step's label and its reason or else what it waits on, then that step's holder, PR and Merge or
  Fire; a card with no track keeps one line, what it waits on else what is next. That line opens
  the work's track page, as the bar does. The summary, Next, Resume, Waiting on and recovered
  hangs leave the card for the track page, `/track/<key>`, which holds them under the full bar
  and every step in order, done ones dated, a wait on another work's step a link to it. A round's
  page shows its work's bar and one line under the header. Flow, the tab between Missions and
  Boards, draws each open tracked work as one line of stops, an arrow from a step to each step of
  another work that waits on it and a dashed line for a wait several steps share, under what waits
  on you now and what moves without you. A hand-started work, a tab that sets a track, keeps a
  card: parked, never stalled, once its session ends, until its last step is done. Take it with
  `./install.sh`, which installs the `track` skill beside the board's own; running sessions pick
  it up when they restart.
- **A stage drawn whole raises no scrollbar of its own**: under always-shown macOS scrollbars, a
  stage that fits, an opened one and a phone's stacked screen that fits no longer scroll a few
  pixels inside their frame beside an empty vertical bar; a picture in one draws at the frame's
  full width. A folded stage keeps its own scroll. Restart the daemon to take it.
- **A Before clicked while Download round makes its file opens**: a strip screen's closed Before
  clicked in the moment the round is being saved opens at once and stays open, where before the
  click did nothing to see and the Before stayed closed. Restart the daemon to take it.
- **A live update of a strip keeps what the reviewer had on it**: a comment queued on a screen
  stays on that screen, its pin, its list entry and its count on the jump row, and goes out with
  Send on the screen's new block, where before the update stranded it and Send dropped it. A
  screen is known by its title, so a comment follows its screen when the update inserts or
  reorders screens, and when the page catches up after its stream dropped. One whose screen the
  update removed or renamed, or whose title more or fewer screens now share, is listed with its
  text at the foot of its strip, marked `lost: screen <title>`, and Send holds it back and says it
  was not sent, where before it vanished and Send dropped it without a word. The jump row
  keeps its scroll and shows the current screen's entry, the last one when the update left fewer
  screens than the one on show, where before it went back to its start. Restart the daemon to
  take it.
- **Returning to the board is instant (ADR 164)**: the daemon keeps a summary of each board file
  in memory, keyed by its size, modified time and inode, and parses a file again only when it
  changed, so the Boards list, the waiting rows and Home's mission cards cost a directory listing;
  state that depends on the clock, a wait that ran out, is worked out at each read. A board page as
  served carries the stages of the round on screen and holds the others, each filled by one read
  of those stages alone when the pager shows its round, an unchanged board file parsed once for
  every flip; the archived `pages/<id>.html` is unchanged, a full render with every stage. A tab reads its board again on a connect or a Back or Forward restore only when its
  stream, the browser's shared one or its own, reports a version, a hash of the page's own copy
  of the board, other than the one it holds. Home and
  the Boards list ask the browser, by speculation rules, to prefetch a board link the pointer rests
  on (`moderate`), and a prefetch joins no stream, renews no sign-in and marks nobody present. A
  request slower than a second writes one line to the daemon's log with its route and duration.
  Restart the daemon to take it.
- **Send asks before it empties a comment box**: a comment box on the round being sent that holds
  typed text or a pasted image nobody added, or an edit of a queued comment not added again, arms
  Send as an unanswered question does, naming what would be lost (`1 comment and 1 image not
  added — send anyway?`, an image still being read as `1 image still loading`) and bringing the
  box on screen. An edit emptied asks nothing: the comment goes as queued. Discuss and a page
  round's own Send and Discuss ask the same, each on its own button, a Discuss reading `— discuss
  anyway?`; only Send asks about an unanswered question. A second press of the button asking goes without it; Escape keeps it.
  Restart the daemon to take it.
- **A mission join can take over at once**: `POST /api/mission/:key/join` with `takeover: true`
  and `now: true` binds the joining session at once and answers 200 `{ bound: true, session }`,
  instead of the 202 pending wait. The session it takes from ends as one a launch replaced: its
  next join is a 409 `ended`, its binding names no mission, and its open rounds and the mission's
  handoff pass to the taker. A session whose process died while its id runs on in another (a
  resume no launch made) ends in that one too. `now` without `takeover` is a 400. A plain
  `takeover: true` still waits. Restart the daemon to take it.
- **A dropped takeover tells its asker**: a session waiting on its takeover whose wait ends
  unbound (another session took the mission at once, the next join bound it after the bound
  process ended, or a later asker's takeover replaced it) reads `takeoverDropped: { key, at }` on
  `GET /api/binding` while it is bound to no mission, where before it waited on with no word. Its
  bind there, or asking again, clears it. Restart the daemon to take it.
- **A strip draws as a viewer, with a jump row of thumbnails (ADR 163)**: one screen's after shot
  at a time, at the card's full width and whole; previous and next buttons that wrap, with an
  `n of N` count; the left and right arrow keys step screens while focus is in the viewer; and a
  jump row under it, one entry per screen, ticked once opened and counting its comments. A shot
  takes an optional `thumb`, a PNG or JPEG data URL at most 320px wide, 640px tall and 32768 bytes,
  drawn as its jump-row picture and stored as an image file beside the board; a shot without one,
  a strip stored before included, gets a numbered chip. A `thumb` wider, taller, larger or of
  another type refuses the post, naming the shot. Restart the daemon to take it.
- **A strip block for screenshots**: `{ kind: 'strip', title, shots: [{ title, summary?, thumb?, after, before? }] }`,
  each side an `html` block as a compare side carries one. The after shots draw in the viewer
  above, each before opens on a click under its after, and a shot's summary is folded under Note;
  on a phone the shots stack. A comment on a shot's stage comes back in the packet and in `read`
  with `shot: { strip, n, title, side }`. A malformed strip is refused whole, naming the fault.
  Restart the daemon to take it.
- **Parked has its own column on the Missions view**, between Waiting and Stalled: a mission whose
  session ended on purpose while its work waits shows there with what it waits for and its Resume
  line. Stalled still means its session died or went silent. Columns now share the width at 200px
  or wider each, so all six sit in one row from 1440px. Restart the daemon to take it.
- **A mission's card shows each hung call its session recovered**: a mission takes a `hangs` list,
  each `{ agent, at, outcome }`, at most 20, written whole like `prs`. The card reads one line for each
  of its newest three, `Hung: <agent>, 5 min ago, resumed` (or `replaced by a fresh agent`, `left for
  the PM`), the whole time in its tooltip, and counts the older ones in one line. A mission with none
  looks as before. Restart the daemon to take it.
- **The board on a phone, and Send moves on (ADR 40)**:
  - **Send and Discuss move on**, on every screen: once your Send or Discuss goes out, its status
    shows for a second, then the page flips to the next round on the board still waiting for you,
    saying "Round 9 still waits", or goes where the logo goes (Missions or Boards, the last used)
    when none waits. A failed send, a round another tab already sent and a round opened from disk
    stay where they are. On a Mac the board's next round then arrives as a banner, not in the tab.
  - **Cmd+Enter sends a mission card's note** (Ctrl+Enter off a Mac), as Send to session does;
    Enter still adds a line.
  - **A phone header that scrolls away**: at 560px and under a round's title, two lines at most,
    and its state line (the round, then `open`, `submitted`, `read-only` or the time left) are page
    text that scrolls off. Only the logo, as the home button, and a ⋯ button float in the top
    corners; ⋯ holds Comment, the theme, Download round and the board and thread ids. No countdown
    shows anywhere else on a phone. A mock drawn full page starts under the two buttons.
  - **The Missions and Boards pages get the same header** on a phone: the Missions and Boards
    switch scrolls off with the page, and ⋯ holds Comment, the theme, the timer's switch and
    Settings, which opens under ⋯.
  - **The round pill reads `‹ 11 / 14 ›`** on a phone: this round of the board's rounds, its arrows
    flipping a round, a dot on the count while another round waits for you. A press on the count
    lists every round number to jump to. The arrows at the screen's edges and the caption above the
    pill are gone there; above 560px the pager is as before.
  - **Pinch to zoom a pulled-out diagram** on a touch screen, around your fingers; one finger pans,
    and a double-tap zooms as a double-click does.
- **The board from your phone, a longer wait and a lasting sign-in (ADR 157, 158, 159)**: take it
  with `./install.sh`, which rebuilds the launcher. Running sessions pick it up when they restart.
  - **A round waits 50 minutes**, up from 40, restarted by each pick, note or comment as before.
  - **Blank buttons are refused**: a post whose option has a missing, blank or non-text label is a
    400 naming the question and the option, and nothing is stored.
  - **The round switcher folds a long board**: when its numbers do not fit it shows the first, the
    last, the ones around the round you are on and each round that waits on you, with … for the rest
    (… shows them all). The round you are on is always in view, and the strip never covers Send or
    Discuss.
  - **Ranking has up and down buttons** on every row, on any device; dragging stays.
  - **A phone layout**: at 560px and under, a round and the missions list are one column, nothing
    scrolls sideways, every control is at least 44px, text fields do not zoom the page, and the round
    switcher is one row.
  - **Away: your own devices reach the board over Tailscale**, off until you run
    `npm run away -- on <name>`. The daemon still listens on this Mac alone; each browser is signed in
    once by a link made on this Mac (`npm run away -- link`), and then reads and answers as one on
    the Mac does, merges included. `npm run away -- off` turns it off. Read SECURITY.md, "Away",
    first. README has the steps.
  - **A sign-in lasts**: a browser stays signed in while it is used at least once in 400 days, where
    it was signed out after 30. Changing the token signs every browser out. A board link tapped on a
    web page opens that board.
- **A round you can still answer says so (ADR 156)**: the state label in a board's top strip reads
  `open` on a round not yet sent whose Send works: the newest round, and an older one that still
  asks a question. Before, it read `read-only` there, above a Send that worked. It still reads
  `read-only` on an older round that asks nothing, on a mock drawn full page that nobody is
  waiting on, and on every round of a board opened from Finder. A round you sent reads
  `submitted` and one an agent is waiting on shows the time left, as before, and the text on
  hover is unchanged.
- **Download round**: a round's page has a Download round button at the right end of the
  round's chip line, or in the top strip when the round is one mock drawn full page, where it stays
  in view as the mock scrolls. On a question round it saves that one round as a single HTML file
  that opens offline: the board's title, the round's number and date, a table of each question with
  its pick and note, then the round in full, with every option and the pick marked, diagrams as
  pictures, each mock a still copy at full height with its scripts left out, comments under what
  they point at and images inside the file. The browser's Print makes a PDF of it. A round not yet
  sent saves too: its file opens on a Not sent line and marks each pick so far as unsent. Pull-out,
  the full-window view of one mock or diagram, has a Download of its own that saves that one alone.
  A board opened from Finder offers none of these.
- **A saved mock is the page itself (ADR 154)**: Download on a mock's Pull-out, and Download round
  on a round that is one mock drawn full page, save the mock as its own working page: its scripts
  run, its diagrams draw, its contents list fills and its controls work, opened from disk with no
  connection. A mock that draws diagrams gets the board's diagram library written into the file,
  about 3.5 MB, so it asks the web for nothing; a library a mock names by an `https:` address
  stays a web address. The file runs the mock's scripts wherever it is opened, so treat one as you
  would the session that made it; its own policy keeps those scripts from loading any other file
  off your disk. It carries none of the comments made on the mock. When a mock cannot be saved
  (the board is not running to hand over the diagram library, the mock has not loaded, or the
  page has been open since before the board was updated), the button says so under itself and
  nothing is saved.
- **A mission's next session picks up the questions the last one left (ADR 151, 153)**: when a session
  joins a mission in place of the one before it, or takes the mission over, each round that
  session left unanswered goes back to waiting in place, whether it was closed at a `/clear` or
  the session's end, had timed out, or was still waiting at the takeover. It keeps its round
  number and everything the board holds for it, gets a fresh clock, and shows under
  Waiting on you again; a tab you still have open on it takes answers again with no reload. Your
  Send reaches the new session, which is told of each reopened round when it joins. A round you
  already sent stays read-only, and rounds of earlier sessions stay closed. A session that left
  the mission on purpose (`/mission off`) with nobody taking over hands its unanswered rounds on
  the same way, to the next session that joins, also when a session in between started on the
  mission and ended or left before it joined. A round nobody answers reopens again for
  the session after, until you send it or a session declines it: `mission close` closes one
  reopened round whose question no longer stands, for good. Before, such a round stayed
  read-only and a late Send reached a session only when it thought to read the board.
- **A handed-over question keeps its mission under Needs you (ADR 155)**: a mission's card stays
  under Needs you while a round reopened for its next session still waits on your answer, also
  after that session posts something newer. Before, the session's next round took the card back
  to Working and the question showed under Waiting on you on the Boards page alone. The card
  clears when you send the round or the session closes it. An older round that merely timed out
  stays off the card, and the card's Fire and Merge buttons still come from each session's
  newest round only.
- **A mission's card opens the question that waits on you**: clicking a card under Needs you opens
  its board at the round that waits on you, a handed-over one included, rather than at the newest
  round. A new question from the mission is announced even while a handed-over one already holds
  the card. A handed-over round you answered or the session closed no longer shows in the
  session's mission lookup. An old open question handed over to a mission's next session goes
  back to waiting like the rest.
- **The top strip lets clicks through**: a click on the empty part of a board's top strip now
  lands on the page under it, so the buttons of a mock's or diagram's full-size view take their
  click where the strip floats over them. The strip's title and controls take theirs as before.
- **The top strip leaves for a mock's own full-size view**: while a mock drawn full page shows a
  full-size view of its own, the top strip is hidden so it does not cover that view's buttons,
  and it is back when the view closes.
- **An image that fails to load is named**: a pasted or dropped image the board cannot load now
  shows a line naming the file, and the other images of that paste are kept.
- **Send and Discuss while pasted images load**: the first of the two you press is the one that
  acts, once the images have loaded; the other button is off until then.
- **A screen run's sign-in can be a link**: a session can now mint a one-time link that, clicked,
  opens the sign-in browser on the Mac running the board; you still sign in there. It logs nobody
  into the board, is good until used or until the board restarts, and lives only in memory. A used
  link says so and points you at the typed command, which still works. The reasoning against the
  30-second board link is in SECURITY.md.
- **Ten sessions can work at once and fourteen be alive, up from six and twelve (ADR 148, 149)**: a
  mission launch now queues past ten sessions working or fourteen alive. A mission held by a tab you
  run yourself no longer takes a slot: the limits count the background sessions alone. While the
  session watcher is down every mission's session counts, as before.
- **Answering a waiting round restarts its wait (ADR 145)**: each answer pick, typed
  note or saved comment on a round a session is waiting on now moves that round's deadline to a
  full wait from that moment, both on the page's own countdown and in the session's wait. A
  round that draws none of that activity still ends one wait after it was posted, as before. A
  session already waiting when the update ships keeps its original fixed deadline,
  unaffected.
- **A late answer wakes the session that asked**: when a Claude Code session's wait on a round
  ends with nobody having answered, the `timeout` result now names an answer watch, a command the
  session runs as a background call (`node <clone>/bin/watch.mjs --board <id> --round <n>`). For up
  to 24 hours it checks the board every 30 seconds, and once the round is sent it wakes the session
  with that round's answers and comments, to act on once: no later round's result carries them
  again, and a round a later result already carried comes back marked `delivered: true`. A late
  pick that differs from something the session already built, fired or merged comes to you as a
  question; nothing built is undone. A Codex or OpenCode session gets no watch and says its wait
  ended, as before. Before, a late Send reached the session only with its next round's result, or
  when it thought to read the board.
- **A retired mission stops asking**: a mission carrying a retired time never shows under Needs
  you or Stalled again, whatever its last rounds or its last "waiting on" say. While it still has
  an open PR (one neither merged nor closed) or a release step waiting, its card sits under
  Waiting with a Retired tag; once it has neither it leaves the Missions page, the Master Chief's
  list and the missions watch's full list, though reading it by key still answers. Its record is still deleted 30 days after it
  retired. Before, a retired mission whose session had gone read Stalled, or Needs you while an
  old round stayed open, and the Master Chief raised it as a live ask.
- **A leftover background job stops needing you**: a blocked background job with no process
  whose session belonged only to missions that are now released, or that another session now
  holds, no longer shows a Needs you card. Every other blocked job keeps its card, as before.
- **A compare card's Comment buttons sit on its BEFORE and AFTER rows**: a side holding a stage
  or a diagram now opens one row with its label, then its title if it has one, its Comment button
  and its chip, and its picture starts under that row, level with the other side's. Before, the
  Comment button (and a title) took a row of their own between the label and the picture. A title
  long enough to wrap still makes its side's row taller.

- **Board pages open at once however many tabs are open**: every board tab and index tab of a
  browser now shares one connection to the daemon through a SharedWorker, where each tab held its
  own. Chrome allows six connections per host over plain HTTP, so through an SSH tunnel the
  seventh page used to wait for a slot. A closed tab still stops counting as watching its board at
  once, and the nobody-is-watching banner still fires after the grace. A tab already open on the
  old page keeps its own stream until reloaded.

- **An oversized post gets a 413, not a dropped connection**: a post over the 25,000,000-byte
  limit, up to 100,000,000 bytes, is now read through, stored nowhere, and answered HTTP 413
  naming the size it read and the byte limit; the next post on the same connection is served
  normally. The MCP shim relays it as "claude-board daemon rejected this board (HTTP 413): ..."
  with no revive command. Past 100,000,000 bytes the daemon still cuts the connection with no
  answer, so the shim refuses such a post before sending it: "ask refused: post is ... bytes, over
  the 25,000,000-byte limit of one post: ...", again with no revive command. Before, the daemon
  dropped the connection mid-upload with no response at all, and the shim told the agent to
  restart a healthy daemon. Every other route answers an oversized body 413 too, naming its size
  and the limit without the board-post advice.
- **A held Pull-out says why nothing opened**: pressing Pull-out on a stage that is still loading
  now shows a note beside the button, "This stage is still loading. Open it full size once it
  shows.", or "This stage did not load. Press again to retry, or reload the page." if the load
  failed; the note stays through a round pushed meanwhile that keeps the stage, and goes away
  once the stage fills in. Before, only the button's tooltip said so, which a sighted reader who
  just clicks never sees.
- **An unstyled mock reads in a dark board**: a stage that sets no color now draws black text,
  blue links and light form controls on its light artboard in both themes (in a dark board its
  text was white on light gray, 1.71:1), and the full-size view shows the artboard where a dark
  board showed a white slab. A stage is told the theme as `data-theme` only; one with a dark
  palette of its own sets `color-scheme: dark` itself.
- **Breaking for a template with its own dark palette: a stage is no longer told a color
  scheme.** The board used to set `color-scheme` on a stage's document beside `data-theme`. It
  now sets `data-theme` and nothing else, and the frame a stage renders in is a light surface
  in both themes. A template that paints a dark palette under `[data-theme="dark"]` and leaves
  any ink to the browser (text with no color, an unstyled link, a native input, a scrollbar)
  now gets the browser's light defaults there: black text and the dark link blue on its own
  dark background, in a stored board the moment it is rendered again. Declare
  `color-scheme: dark` beside the dark palette and the dark defaults come back (measured in
  Chrome on a `#14161a` background: text 18.11:1, link 7.58:1, input text 11.20:1, button text
  5.33:1). `prefers-color-scheme` inside a stage now reads light whatever the board's theme or
  the OS, so key on `data-theme`. The full-size copy a Pull-out opens is told the same
  `data-theme`, so a template draws the same side of its palette there as in its block.
- **A stage fits its mock, and every stage and diagram has a Pull-out**: a stage outside a
  page board now takes its content's height up to 600px instead of a fixed 320px box with a
  drag grip; past 600px it folds, scrolling inside, and Show full height under the frame opens
  it in place (ADR 119). One button in the top-right corner of every stage and diagram opens it
  full size, including a stage inside a question, which had no way in before; the expand pills
  are gone (ADR 120). An in-page link in a stage that shows its whole mock now scrolls the
  board to the target, and one in a stage that scrolls inside moves only the frame, no longer
  the board as well.
- **Remote review**: answer a second Mac's boards from the Mac you sit at. One
  `LocalForward 7392 127.0.0.1:7391` in `~/.ssh/config` carries the remote daemon, which stays
  loopback-only; `npm run remote -- login` logs your browser in over SSH, and `npm run remote -- open <url|id>` opens a board the agent printed. The address is
  `localhost:7392`, so the remote login and your own board's login never overwrite each other.
  Setup and limits in INSTALL.md (ADR 118).
- **A label with `<br/>` or `<b>` no longer waves a diagram through**: the door's sandbox was
  missing the DOM method Mermaid's sanitizer calls on HTML in a label, so any such diagram
  failed open unchecked; the sandbox now has it, so these diagrams are checked and a broken
  one is refused like any other.
- **Bad diagrams refuse a post**: alongside the failed-reference refusal, a `mermaid` block or
  `mermaid` fence in `markdown` that does not parse now sends a 400 naming each failed diagram
  and its first error line, so the source is fixed and posted again (ADR 117).
- **Diagrams on an earlier round render**: a mermaid block on a round that is not
  the page on screen used to be drawn while hidden and came out blank for good;
  it is now drawn by the flip that shows it, and a theme switch redraws only the
  page on screen.
- **Codex and OpenCode**: `install.sh` registers the board with every client it finds
  on `PATH` (`claude mcp add`, `codex mcp add`, one key in OpenCode's `opencode.json`)
  and needs only one of the three; the Codex and OpenCode registrations carry
  `CLAUDE_BOARD_CLIENT`, the interactivity declaration the shim's no-human guard
  accepts in place of Claude Code's entrypoint (ADR 116); the manual is copied to
  `~/.agents/skills/` for Codex; `uninstall.sh` takes all of it back.

## 0.1.0 - 2026-08-12

claude-board is a local review surface for Claude Code: instead of asking questions
one at a time in a terminal, the agent posts a browser board carrying every question
and its rendered context at once, and you answer or comment on any of it before
sending one packet back.

- **The board**: markdown, diagrams, code, comparisons and rendered artifacts as
  blocks, each with its own answer widget; comment on a whole block, a diagram node
  or an element inside a rendered mock; unanswered comes back explicit, never
  defaulted.
- **Install**: as a Claude Code plugin, the repo its own marketplace, or from a
  clone; both run the same idempotent `install.sh`, which builds a signed launcher
  app to hold the macOS folder-access grant instead of `node` itself.
- **Security and browser access**: reads are gated behind a local credential; only
  a browser claude-board has authorized can open a board, and a bare `authorize.mjs`
  command opens a new one; a pre-launch audit hardened ids, cookies, working
  directory and uninstall.
- **The index page**: lists every thread with its rounds-left count, filters by
  title, project or thread id, and searches inside archived boards; a board
  double-clicked from Finder still renders read-only with no daemon running.
- **The menu bar item, and an optional pomodoro timer**: a status item giving quick
  access to the boards still waiting on an answer, plus a work timer it and the
  index page both read — off by default, opt-in from the settings panel — with its
  own boundary notification, cues chosen by ear, and a show/hide toggle that
  survives reinstall.
- **Tests and docs**: 56 checks (`npm run check`) covering the daemon, rendering
  and the install path, node only, no browser and no network; ADR, DESIGN,
  SECURITY, PROTOCOL and QUIRKS docs kept current alongside the code, plus an
  example skill showing how to build a board-backed interview, deliberately not
  installed.

Between tags, commit messages remain release-note grade: `git log` is the record
of what shipped since the last entry here.
