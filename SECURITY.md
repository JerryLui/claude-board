# Security

claude-board runs an always-on HTTP daemon as your login user and serves it pages
containing excerpts of your source files.

**Status: pre-release.** [Known and unclosed](#known-and-unclosed) and [what is
deliberately not defended](#not-defended-by-design) are both worth reading before
installing.

## Threat model

One human, one machine, and that human's browsers: the ones on the machine and, while
[away](#away-your-own-devices-over-tailscale) is on, the ones they signed in on their own
devices. Everything below assumes an attacker who is *not* you and not on your machine, plus
a partial defence against local software that is not the daemon's own session.

**What is being protected**, in the order that matters:

- **The integrity of the reviewer's decision.** A submitted board is not a record; it is
  an input the agent then acts on. Everything else here is data, and this one is
  authority. Board content is agent-authored and untrusted, and it shares a screen with
  the controls that record an answer — so the invariant the rest of this document
  enforces is that **a stage may propose; it may never decide**. A forged submit is worse
  than a leaked board, because what gets counterfeited is the human's judgement.
- **Board content, and the source excerpts inside it.** A board embeds whatever it
  resolved, snapshotted at post time, plus every question, answer and comment. Reading a
  board is reading the code it quotes — including anything an allowlisted root can reach.
- **The daemon's TCC grants.** The bundle holds access to `~/Documents`, `~/Desktop` and
  `~/Downloads`, and — once a reviewer has answered the dialog a board-opening click
  raises — permission to script each browser it has asked about (ADR 93; "What a
  board-opening click may do to your browser" below). Both are capabilities the
  terminal-hosted agent does not itself have, so anything that can make the daemon read a
  file is spending the daemon's grants rather than its own, and anything that can make it
  script a browser is spending one that reaches every open tab's URL.

### Defended

#### The network

The daemon binds `127.0.0.1` only, with away on as with it off. A request whose `Host` is neither
a loopback name nor the one configured away name is refused with a bodyless 403, which closes
DNS rebinding: a page on any origin that resolves a hostname it controls to `127.0.0.1` arrives
with that hostname in `Host` and is rejected. So is a loopback name that came through a forwarder
([Away](#away-your-own-devices-over-tailscale)). Each refused host is written to the daemon's log with
its reason, once an hour per host and reason and at most 20 of them an hour, so a caller cannot
grow the log at will.

#### Away: your own devices over Tailscale

Off until you run `node bin/away.mjs on <name>` (ADR 158). It puts Tailscale's forwarder
(`tailscale serve`) in front of the port: a device on your Tailscale network opens
`https://board.example.ts.net`, Tailscale answers it on this Mac and hands it to the daemon
over loopback. Nothing listens on your network and nothing is on the internet.

**Who can connect, and who gets in.** Any device your Tailscale network lets reach this Mac can
connect, every device on your own login among them; the board does not ask which device it is, and
no header the forwarder adds lets anyone in, since any local program can write one. Connecting gets a
refusal. What gets in is a browser signed in by a link made on this Mac. The forwarder passes on
whatever `Host` a device sends, a loopback name included, so a loopback name carrying an
`X-Forwarded-For`, `-Host` or `-Proto` header, which the forwarder always adds, is refused, with away
on or off.

| Caller | What it gets |
| --- | --- |
| A signed-in browser, on this Mac or away | Reads every board and the missions list, answers any open round, a Fire or merge yes included ("What the cookie may write" below) |
| A device on your Tailscale network that opened no link | Refused; the sign-in page for a link it holds, and the mermaid engine's public bytes, are all it can fetch |
| A program on this Mac without the secret | Refused, by the local address and through the forwarder alike, save the open routes below, which a loopback name through the forwarder does not reach |
| A program holding the secret, through the forwarder | Refused like any other: the secret header is ignored there, so nothing away posts a board, mints a link or reads a file for a caller. It can derive the cookie, as it can here |
| Another website's page, in any signed-in browser | Refused, save that a tapped link to a board opens it ("A web page you happen to be visiting" below) |
| A device naming a loopback host through the forwarder | 403 on every route, the open ones included |
| A request naming any other host | 403 |
| The internet | Nothing: `on` refuses while Funnel is on, and takes the forwarder down if Funnel is on after. A Funnel you turn on later is yours to notice; `status` names it. It would expose the refusals above, not the boards |

**The setting** is one file beside the secret, `~/.config/claude-board/away`, holding one lowercase
`<machine>.<tailnet>.ts.net` name. It is read on every request, so `off` stops every request at
once, and an event stream a device already holds open within one heartbeat (15 s). A file that is not
plain, not yours, open to other users, a link, longer than one name or anything but one such name
reads as off. A reinstall and an uninstall both leave it.

**The link** (`node bin/away.mjs link`) works once, for 10 minutes, on the away name alone: shown to
the local address it is spent and signs in nobody. A `GET` of it answers a page with one button and
spends nothing, because a chat's link preview fetches it before you do; the button's `POST` spends
it, and is taken only with an `Origin` of the away name itself. The page runs no script and cannot
be framed. A link is tied to the secret it was made under, so changing the secret voids it.

**What `on` and `off` check.** `on` publishes only when Tailscale runs, when the name you typed is
the name Tailscale gives this Mac, when Funnel is off and when the forwarder serves nothing else on port 443, and it
takes everything back down if the forwarder does not come up whole. `off` removes the file first,
so the daemon refuses the name even where the forwarder cannot be reached, and leaves alone a
handler that is not this board's. Neither signs a browser out: a browser signed in before `off` is signed
in again after the next `on`. Changing the secret is what signs browsers out, all of them.

What this accepts is under [Not defended, by design](#not-defended-by-design).

#### A web page you happen to be visiting

Cross-origin writes are refused by an origin check. A loopback `Host` check alone does
*not* stop a page doing `fetch('http://127.0.0.1:7391/…')`, because the browser sets a
loopback `Host` itself, and the bodyless POST routes — the pomodoro controls — are CORS simple
requests, so no preflight blocks them. The routes that take a JSON body are not reachable that way
in the first place: every body must be `application/json` (415 otherwise), which is not a simple
content type, so those always cost a preflight. The origin check is what stands in front of the
bodyless ones. The daemon's own origin is the one the request came in on: `http://<host>` on a
loopback name, `https://<away name>` away, so a page on one is another site to the other.

Reads with the session cookie are held to the same check, and that cookie is `SameSite=Strict`, so a
browser sends it on nothing another site starts. One thing is opened to another site: a tapped link
to a board opens it, on a second cookie, `cb_tap` (ADR 159). That one is `SameSite=Lax`, so it travels
when you follow a link, and there it is accepted for a `GET` of `/b/<id>` alone: not `/`, `/flow` or `/boards`,
where one click writes (Done on a step, the timer's buttons), no mission's front page, and no API,
event stream, asset, image or write. It renews no sign-in and its value is not the session's. The request may carry no `Origin`, may be no prefetch, and where the
browser sends `Sec-Fetch-*` must be a top-level navigation to a document. The page that linked it
reads nothing: the board opens in its own tab, its pages send `Cross-Origin-Opener-Policy:
same-origin` and refuse to be framed, the id is 128 random bits, and that `GET` writes nothing. Once
open, the page's own requests are the board's, and carry the session cookie. A board's page and its
`?outline` also carry the picks, and the first 80 characters of each written answer, of the other
boards of its mission (ADR 189), to those same readers.

The tap cookie also decides what a refused list says. A link followed to `/`, `/flow` or `/boards` from
another site, or in a browser that sends no `Sec-Fetch-Site`, still answers 401, with a page saying
the browser is signed in and the address to type. That page has no link, button or script, so the
second click of a double click baited on another page lands on nothing.

A list or a mission's front page also opens on the tap cookie when the browser says no page started the
request, `Sec-Fetch-Site: none` (ADR 187): Safari holds the session cookie back from an address typed
while the tab shows another site and from a restored tab, and a signed-in phone would read as signed out.
Safari says the same when a script on another site walks the tab's history, so that script can bring a
list on screen in your tab. It reads nothing of it, and cannot bait a click there: a page opened so takes
none until a second has passed since it was shown, came back to the front or was last clicked. Once you
have clicked in it, it holds no more.

What another site's link opens does not rest on `Sec-Fetch-*`, which a browser may leave off a request to `http://127.0.0.1`:
in one that does, the session cookie still stays off another site's link. What `SameSite` does not tell apart is
another site on the same host: to a browser every port on `127.0.0.1` is one site. `Sec-Fetch-Site:
same-site` refuses such a page every read but the tap's; in a browser that leaves the header off, a
link on one opens the lists signed in.

#### Another local process asking the daemon to read a file for you

Creating a board and minting a sign-in link are the two routes that resolve a path. Without a gate
on the first, any process that could open a socket to the port could post a board naming any
directory and read the result back off the served page, with the daemon's privileges, not its own.
So both routes require a local secret, sent in a request header, by the session's own MCP shim for
a board; the credential is what keeps "can reach the port" from meaning "can spend the daemon's
grants". `PROTOCOL.md` "The local secret" carries the file's path, mode and generation.

Be precise about who that stops. It bounds callers that can reach loopback but **cannot
read your home directory** — a sandboxed process, a container publishing on host
loopback. It does **not** bound a process that TCC refused: TCC gates `~/Documents`,
`~/Desktop` and `~/Downloads`, not `~/.config`, so such a process reads the secret file
directly and then names whatever `cwd` it likes. Related: the shim presents the secret to
whatever holds `127.0.0.1:7391` without authenticating the peer first, so a process that
squats the port during a restart window is handed the credential it could not read.

#### What the launcher bundle is for

Those same three directories are why the plist runs
`~/Applications/claude-board.app` rather than `node` directly. TCC identifies an
application by its code signature and its enclosing bundle, so telling launchd to run the
interpreter would mean granting `~/Documents` to *every* node program on the machine — and
homebrew's node is ad-hoc signed under a versioned Cellar path, so `brew upgrade node` would
silently revoke that grant anyway. `install.sh` compiles `bin/launcher.c` into a bundle of
our own instead (identifier `io.github.jerrylui.claude-board`, signed ad-hoc or with
[a certificate of yours](#a-certificate-that-keeps-the-grant)): one application, one folder,
revocable on its own, listed under its own name. It forks node rather than exec'ing it,
because TCC decides against the responsible process and a child inherits its parent's.

The path the launcher runs is compiled in rather than read from the plist. If it ran
whatever the plist named, anything able to rewrite a file in `~/Library/LaunchAgents` —
which is to say any process running as you, including one TCC has refused — could spend
the bundle's grant on its own code.

#### The environment the daemon runs in

The launcher `execve`s with an environment it
constructs itself rather than passing its own through (`bin/launcher.c`, `OVERRIDE_ENV` /
`PASSTHROUGH_NAMES`). The four variables that decide what the daemon may read and
write — `HOME`, `PATH`, `CLAUDE_BOARD_HOME`, `CLAUDE_BOARD_REF_ROOTS` — are compiled in,
alongside `CLAUDE_BOARD_NODE`, `CLAUDE_BOARD_DAEMON` and `CLAUDE_BOARD_REPO_ROOT`. `PATH`
is baked fixed, since the daemon shells out to `osascript` and `open`. A short allowlist
is read from the plist beyond that — `PASSTHROUGH_NAMES` — and seven of its eight entries
are timing and port knobs (`CLAUDE_BOARD_PORT` through `CLAUDE_BOARD_HANDOFF_TTL_MS`), none
of which can change what directory the grant reaches. The eighth, `TMPDIR`, is not a knob:
it names a directory, and it is relayed verbatim rather than compiled in. What it does not
reach: the four variables named above — `HOME`, `PATH`, `CLAUDE_BOARD_HOME`,
`CLAUDE_BOARD_REF_ROOTS` — stay compiled in and are never derived from it; this repo ships
with zero npm dependencies (everything under `src/vendor/` is vendored in-tree), and nothing
on the request path in `bin/daemon.mjs` or `src/` reads `process.env.TMPDIR` or calls
`os.tmpdir()`, so a rewritten `TMPDIR` cannot retarget what board data is read, written or
served. What it can reach: wherever Node's own runtime, or the `osascript`/`open` binaries
themselves, would drop a scratch file if they ever consulted it — the same directory macOS's
own launchd session already sets `TMPDIR` to for most processes on its own account
(`test/check-launcher-env.mjs`), not a new one the grant did not already have.

Everything else, `NODE_OPTIONS` and `CLAUDE_BOARD_SECRET_FILE` included, is never placed
in the child's environment at all — and with `HOME` baked, `~/.config/claude-board/secret`
is the only secret path the process can reach. The two boundary variables are therefore
**not** written into the plist when a launcher bundle is in use, since a copy there would read as though rewriting the plist
could still move the boundary; a customised value is carried across reinstalls through a
record file in the 0700 directory beside the secret.

#### A second process of the bundle, holding the same credential

The launcher forks a
second child beside node — `claude-board --menubar`, the macOS status item (`ADR.md` entry
72, `bin/menubar.m`). It is the same `CFBundleExecutable`, so it runs under the same
signature, the same bundle identifier and the same TCC identity as the daemon, and it
reads the same 0600 secret and sends it in the same `x-claude-board-secret` header to
`127.0.0.1:<port>`. That makes it the second holder of the credential after the MCP shim,
and worth stating on its own terms.

What it does *not* widen, as a client of the daemon: it binds no port, listens on
nothing, and is unreachable from the network, from a web page and from another local
process. It resolves no path, creates no board and starts no sign-in, the two routes that
spend the Documents grant, so nothing it can do reaches *that* grant. Every route it uses
is one the browser cookie already reaches (`POMODORO_COOKIE_ACTIONS`, plus the reads),
which is why the feature added no API for it. And its secret path is derived from `HOME`
rather than read from `CLAUDE_BOARD_SECRET_FILE` — that variable is kept out of this
child's environment exactly as it is kept out of the daemon's, so the property above
("with `HOME` baked, `~/.config/claude-board/secret` is the only secret path the process
can reach") holds for both children and not just one.

What it does cost, precisely: one more process holding the secret in memory, and one more
process presenting it to whatever holds `127.0.0.1:<port>` without authenticating the peer
first — the same port-squatting window the shim already lives with, now entered every 15
seconds for the length of a login session rather than once per session start. The
credential is re-read from disk after any failed request rather than cached for the
process's life, so rotating the secret file takes effect on the next poll instead of
requiring a logout. That peer-authentication gap is real but bounded: the credential
reaches whoever is squatting the port, and goes no further than that.

What stops it going further: all three of this process's HTTP request sites —
`cb_request`'s own session, `CBStreamProbe` and `CBEventStream` — implement
`NSURLSessionTaskDelegate`'s `willPerformHTTPRedirection:` and return
`completionHandler(nil)`, refusing every redirect unconditionally, not only an off-origin
one. Before this, none of them supplied a delegate at all, so `NSURLSession`'s default
behaviour was to auto-follow a `302` and carry the `x-claude-board-secret` header to
whatever host the response's `Location:` named — laundered off the machine entirely through
this TCC-granted bundle, at the hands of whichever local process was squatting the port. A
loopback client here never has a request that is correctly redirected, so refusing every
redirect costs nothing legitimate.

It does hold one capability the daemon's HTTP surface does not, and it is the next section:
a click on a waiting row asks the scriptable browsers whether one of them is already
showing that board. That is the same errand the banner's click child performs, through the
same function in `bin/launcher.c`, so the two surfaces spend one grant between them.

#### What a board-opening click may do to your browser

ADR 93. Clicking a Banner, or a waiting row in the menu bar popover, no longer piles a
second tab on a board that is already open: the bundle asks the scriptable browsers whether
one of them is showing that board's URL, and raises that tab instead of opening one. The
question is an Apple Event, so it is a TCC grant of its own — **Automation**, held per
(claude-board, browser) pair and listed in System Settings > Privacy & Security >
Automation, entirely separate from the folder grants above.

- **What is asked.** Per browser: each window's each tab's URL, compared against the one
  board URL the click carries. On a match, that tab becomes its window's current one, the
  window comes forward, and the application activates. Nothing is read out of a page,
  typed into one, navigated or closed.
- **What the grant is nevertheless worth.** More than that question. Automation is not
  per-script: anything running as this bundle, once a browser has been allowed, can send
  that browser any Apple Event it understands — which includes reading every open tab's
  URL, and opening pages. So this is a genuine widening beyond the three folders, it sits
  inside the same trust boundary as the Documents grant (whoever can write the clone owns
  the next install), and it is worth reading beside that one rather than instead of it.
- **Which browsers, and only when running.** Safari and the Chromium family — Google
  Chrome, Microsoft Edge, Brave Browser, Chromium — and only ones already running: the
  process table is checked before anything is spawned, so a click never launches a browser
  and never raises a dialog for an application nobody opened. Firefox is not scriptable, is
  never asked, and keeps the second tab.
- **When you are asked.** Once per browser, the first time a click reaches one; macOS
  records the answer and answers from its record afterwards, "Don't Allow" included. The
  sentence in that dialog is the bundle's `NSAppleEventsUsageDescription`, which reads
  *"claude-board brings the tab a board is already open in to the front, instead of opening
  a second one."*
- **What a refusal costs.** The raise, and nothing else. No grant, no browser running, no
  matching tab, no `osascript`, a script still waiting on an unanswered dialog: every one
  of them falls through to opening the URL exactly as it did before ADR 93.

`osascript` is resolved against the launcher's compiled-in `PATH` rather than the
environment, like everything else this bundle runs, and the only thing spliced into the
script is a URL that has already passed the board-URL scanner in C — printable ASCII, no
quote and no backslash, one `/b/<id>` segment on this daemon's own port.

#### The build

`install.sh` compiles a *staged copy* of `bin/launcher.c` with `-iquote`,
inside the throwaway directory it generates `launcher_paths.h` into. Since a quoted
`#include` searches the including file's own directory first and no include path reaches
back into the clone, a `launcher_paths.h` planted next to `bin/launcher.c` cannot shadow
the generated one — structural, rather than a check that can rot. A leftover in the clone
still draws one non-fatal warning naming it.

#### The code the bundle runs

`bin/daemon.mjs` and the whole of `src/` are staged into
`claude-board.app/Contents/Resources` before the `codesign` call, so the signature
covers the payload's bytes at the moment it is made. **Nothing re-checks those bytes at
launch — see [Known and unclosed](#known-and-unclosed).** `bin/mcp.mjs` and
`bin/authorize.mjs` are deliberately not copied: they are the shim, invoked at the clone's
own absolute path, never under the TCC-granted identity. The rebuild stamp
(`~/.config/claude-board/launcher.stamp`) folds in a
content-only digest of that payload, so a reinstall that changed nothing rebuilds nothing
and an already-granted user is never re-prompted by a routine `git pull && ./install.sh`.
The digest refuses any non-regular file outright and the staging copy dereferences with
`cp -RL`, so the digest and the signed payload describe the same bytes.

The clone is a build input, not a live execution path: a `git pull` alone changes nothing
about what is running until `install.sh` runs again, and a bare `launchctl kickstart` no
longer picks up a source edit (QUIRKS.md). There is no auto-update and nothing checks for
one, so pulling and reinstalling a security fix is the reader's job, not the daemon's.

**Known limits of that:**

- **A rebuild costs the grant, on purpose, unless you made a certificate.** Every value that
  decides what the daemon may read or write is an input to the bundle's own bytes, so changing
  any of them changes the cdhash, and an ad-hoc signed app is its cdhash to macOS, which
  re-prompts for Documents access on the next launch. That is the design working — the alternative is a boundary a rewritable plist could move without
  a rebuild — but a user meets it as friction: retargeting `CLAUDE_BOARD_REF_ROOTS`, or
  editing anything under `src/`, costs a fresh TCC prompt.
- **Whoever can write the clone owns the *next* install, not the running daemon.**
  `install.sh` builds the launcher and its payload from the clone, so a poisoned clone
  followed by a reinstall lands inside the signature. Ad-hoc signed, it cannot do so
  silently: the poisoned bundle carries a different cdhash than the one already granted, so
  the reinstall re-prompts, and an attacker who cannot click through that prompt gets
  nothing. **With the certificate it can**: the poisoned bundle is the same app to macOS and
  nothing re-prompts (next section). Treat the clone directory and the LaunchAgents plist as
  inside the trust boundary.
- **A plugin install has a checkout where the clone would be, same boundary.** Installing
  through the Claude Code plugin route (README, "Installing as a Claude Code plugin")
  copies `bin/`, `src/`, `skills/` and the two scripts out of the plugin cache into
  `~/Library/Application Support/claude-board-checkout` and installs from there — the
  cache itself is versioned and swept on update, so nothing durable points into it. The
  checkout is the clone's stand-in everywhere the two paragraphs above say "clone":
  whoever can write it owns the next install, re-prompted or not as there. It is refreshed
  by `/claude-board:install`, never by the daemon; plugin updates change nothing until
  that runs. Everything the plugin itself registers is inert delivery — no MCP server,
  no hooks, one user-invoked install skill.

#### A certificate that keeps the grant

Optional, and yours to make ([INSTALL.md](INSTALL.md), ADR 188). With a certificate named
`claude-board-sign` in the keychain, `install.sh` signs the bundle with it instead of ad-hoc.

- **What it changes.** macOS ties a grant to the app's designated requirement. Ad-hoc, that is
  the cdhash, so all changed code is a new app. With the certificate it is the bundle
  identifier plus the certificate, the same for every build, so an update keeps its access to
  Documents and the other folders, and the browsers it may control.
- **What it risks.** The re-prompt was also the alarm. A program running as you that can use the
  certificate, or that changes the clone before your next install, can put its own code in the app
  and keep the app's access, and nothing asks. After **Always Allow** any such program can use it
  through `codesign` with no prompt; choosing **Allow** instead asks for the password at each
  signing.
- **What holds.** The key cannot be exported from the keychain, so it signs on this Mac alone.
  macOS does not trust the certificate, and need not: it vouches for nothing but sameness.
- **When it cannot sign.** The install stops before the installed app, its plist or its job is
  touched, rather than falling back to an ad-hoc signature or bare node, either of which loses
  the grant. The same where the keychain cannot be read, or holds two of the name. Not so where
  it reads fine and no longer lists the certificate: that is a Mac without one, so the app is
  signed ad-hoc and the grant is lost, and the install says so in a warning.

Deleting the certificate and reinstalling brings the ad-hoc signature and its re-prompt back.

#### Where a reference can reach

A reference resolves in exactly two places: inside the
board's own project directory, or inside the reference allowlist —
`CLAUDE_BOARD_REF_ROOTS`, colon-separated absolute paths. Anywhere else is refused, and since
ADR 112 the refusal is the whole post's: a 400 naming the boundary and the ways out, one message
per failed reference, nothing stored (the block-level `error` survives only on boards stored
before that entry). `PROTOCOL.md` carries the
enumerated rules — what is refused, in what order, and on what. What matters here is that
every path is resolved through `realpath` before it is checked, so `../` traversal and a
symlink aimed out of the project or out of a root are refused alike; that `/`, `$HOME` and
anything above `$HOME` are never usable as roots; and that a root or a spec that fails
validation is dropped rather than widened, so a malformed `CLAUDE_BOARD_REF_ROOTS` grants
nothing rather than granting a neighbouring directory nobody named.

That realpath discipline covers the reference being resolved; the confinement root it is
checked against gets the same treatment now, not just a one-time trust. The project
directory (`cwd`, which becomes `root` for every reference resolved inside it) is validated
by the same `resolveBoardCwd` twice: once when the board is created (`bindBoardCwd`,
`src/board.mjs`), and again — a genuine re-validation, not a cached answer — by
`resolvePath` (`src/resolve.mjs`) at reference-resolution time, on every single reference
that board ever resolves, rather than trusting the bind-time result for the board's whole
life. The re-validation is what stops a project directory swapped for a symlink to `$HOME`
or `/` in the gap between board creation and reference resolution: without it, a bare
`realpathSync(cwd)` at resolution time would silently hand out whatever the swapped name now
resolves to as the confinement root, a moment before a reference like `.ssh/id_rsa` was
checked against it and read.

#### What the default allowlist is

`~/.claude/skills`, `~/.claude/commands`,
`~/.claude/agents` and `~/Documents/renders`. Under `~/.claude` that is three directories,
not the whole of it, which also holds `.credentials.json`, `settings.json`, shell
snapshots and every project's transcripts. The fourth is the render directory the render
skills already write into, so a page an agent just rendered can be posted by reference
rather than pasted in by value. Every default root is a directory only this user writes
to: a world-writable one (`/tmp`) is deliberately not a default, since a default reaches
every install on the next upgrade and a reference root is read on an agent's say-so. Name
it yourself if you want it. An *absent* `CLAUDE_BOARD_REF_ROOTS` means the project
directory alone. The default lives in `install.sh` rather than in the daemon's code, so
the boundary only ever widens during an install that prints the roots it resolved. A value
you narrowed once is carried forward across an upgrade, but not frozen: any directory the
*current* defaults name that your carried-forward record is missing is added back in on the
next install and named on screen (`ADR.md` entry 36) — a record predating
`~/Documents/renders` is exactly the case that forced this. Narrowing a directory the
defaults do not name still survives indefinitely; keeping the list genuinely short now
takes reasserting `CLAUDE_BOARD_REF_ROOTS` explicitly rather than trusting the record's
inertia.

The allowlist is wider than a project-directory-only boundary (`ADR.md` entry 3):
resolving a reference is only ever a read, and a session that could never show you the
skill or command file it was discussing was the case that forced it. The cost is worth
stating plainly. A board embeds what it resolves, so anything under an allowlisted root
can end up quoted into a board and readable by anyone holding the session credential — the
allowlist is the set of directories you are willing to have quoted. Neither the daemon nor
a reference ever writes to any of it.

#### The file that is checked is the file that is read

A path is a name, not a thing:
checking a name and then re-opening it is two lookups with a gap, and anything that can
write inside an allowlisted root can change what the name means during that gap. So a
reference is opened exactly once, refusing to follow a symlink in any component while it
does, and every later question — regular file, under the cap, what are its bytes — is
asked of that one descriptor rather than of the name again.

#### Another local process reading your boards, or forging an answer on one

Every route but `GET /api/health`, `GET /auth/<token>`, `GET /signin/<token>` and
`GET /b/mermaid-<hash>.js` requires a credential; away, all but `/auth/<token>`, its `GET` and its
page's `POST`, and the mermaid file do, and the cookies are the only credentials taken there. That
covers the index, a board page, archive search, the blocking wait and the event stream alike. Not every one of those
accepts the *same* credential, though: `GET /api/board/:id/wait` also writes — `handleWait`
persists the board on its timeout branch and spends undelivered comments on every branch — so
it is gated exactly like a write, the secret only, never the cookie alone.
`GET /api/board/:id/read` (ADR 115) is held to the secret alone for a different reason: it writes
nothing, but its caller is a tool and never a page, and the session cookie is exactly the
credential a cross-origin GET could ride in on. Every other route in that list accepts either,
and the pages "A web page you happen to be visiting" above names, the tap cookie too.
(`/auth/<token>` is the route that *hands out* the credential, so it cannot require one; it is
protected by the token being unguessable, single-use and short-lived, seconds on this Mac and ten
minutes away. `/signin/<token>` hands out
nothing at all: see [The sign-in link](#the-sign-in-link). The last open route is the vendored mermaid
engine, and only that one name shape: the caller it is open for is a board page's own `html` stage,
which is sandboxed with no `allow-same-origin` and so holds no credential by construction (the
board page reads the same file too, with its cookie, to write it into a saved mock, `ADR.md`
entry 154), and what the route hands back is a third-party library's public bytes under a name that is a digest of
them, on this Mac and away alike — no board, no path, no store contents. `ui-<hash>.js` and `styles-<hash>.css` are this
board's own behaviour and stay gated.) There are exactly two
credentials: the secret file above, and a session cookie the daemon derives from it and hands to
your browser through that single-use handoff, with the tap cookie beside it, which opens
pages and nothing else. **The cookie has a caveat worth reading
before you rely on it — see "Any other HTTP server on your machine" under [Known and
unclosed](#known-and-unclosed).** Nothing you can bookmark carries a credential. If a
browser ends up holding nothing — cleared cookies, a second profile, a different browser —
the refusal page names one command that fixes it: `node bin/authorize.mjs` from your clone. A
signed-in browser another page sent to a list is told to type the address instead.

The refusal page runs one script, its command's copy button. That page's own policy admits it by its
hash and no other script, and allows no request, no form and nothing loaded, so the script can put
the command on your clipboard when you press the button and can send nothing anywhere. It is the same
script for everyone and holds nothing about the board, the store or the request. In a browser that
runs no script the button is not shown and the command is there to select.

#### The sign-in link

`GET /signin/<token>` is the one token in a URL with no lifetime, and the handoff's 30 seconds
are the reason that needs saying. A handoff is short because what it hands out is a credential:
whoever redeems it reads every board and can answer any open round, for as long as that browser is
used. An away link is ten minutes, with a page in front of it, for the same reason. A sign-in link
logs nobody in. Its token lives in a store of its own that `/auth/<token>` never reads, the route
sets no cookie, and all a click does is start one command, which opens a browser on the Mac
running the daemon, where a person still has to sign in. Whoever spends a link they should not
hold gets a sign-in window on your screen and no session on the board. It also waits on something
a handoff does not: a handoff covers a browser launching, this covers a person reading a chat and
coming to the machine, which 30 seconds would not reach.

What bounds it instead:

- **One use.** The token is deleted before anything starts. Used and unknown read as one page.
- **Memory only.** It is never written to disk, a log line, a board or a card, and a daemon
  restart voids every unused link. Persisting it is what the handoff's design refuses, and the
  same refusal holds here.
- **The secret to mint.** The session cookie is refused, so a browser cannot mint one.
- **A fixed command.** The caller names an app (`^[a-z][a-z0-9-]{0,63}$`) and an absolute path to an
  existing file, and neither reaches a shell. The script is not the caller's to name:
  `CLAUDE_BOARD_SIGNIN_SCRIPT` is not on the launcher's allowlist, so under the bundle it is always
  `~/.claude/scripts/ui-evidence/capture.mjs` from the compiled-in `HOME`. The variable reaches only
  a daemon run out of a clone, as the checks do.

The run's stderr goes to the daemon's owner-only log, so a Google profile it could not remove is on
record there, along with the URLs its fence refused. The token is not among them: the command is
never given it.

The mint checks the recipe path with the daemon's grants, so the secret's holder learns whether a
file exists. It reads none of it back, which is less than `POST /api/board` gives the same caller.
The residual risks are under [Known and unclosed](#known-and-unclosed) and [Not defended, by
design](#not-defended-by-design).

#### What the cookie may write

The tap cookie (ADR 159) writes nothing. The secret authorizes every write, on this Mac; the session
cookie authorizes a strictly smaller, closed
set, the same on this Mac and away, enumerated in `PROTOCOL.md` "The browser session cookie". Six
named lists carry it — `BOARD_COOKIE_ACTIONS`, `POMODORO_COOKIE_ACTIONS`, `STORE_COOKIE_ACTIONS`,
`MISSION_COOKIE_ACTIONS` (a Stop or a comment from a mission's front page, which an agent carries
or does not, and Check again, which writes nothing), `STEP_COOKIE_ACTIONS` (Done on a step of the PM's that waits on a link, the one track
write a browser makes) and `STREAM_COOKIE_ACTIONS` (a tab registered or beaten for on its browser's shared
stream, which reaches what holding a board's stream already does), all in `src/server.mjs` — and that they are named lists rather than an `/api/<thing>/*` prefix match is
what keeps a route added later secret-only until someone widens it deliberately. The set reaches
further than the name suggests: a browser holding only the cookie drives the whole pomodoro clock
— every duration along with the notify toggle, the round-banner level, and the Master switch (`enabled`) — reports a
board Attended or not, reports the reviewer's activity on a round (which moves a waiting round's deadline later, ADR 145,
and answers nothing), ticks a step of the PM's that waits on a link, and prunes the store.

The `attended` report and the round-banner level are why each of them has to be authenticated at
all, and they are not the same
size. A forged `attended` report silences the Stranded banner for one board, in memory, until the
daemon restarts. The round-banner level is the larger one: `bannerLevel: 'off'` through
`settings` is merged into the stored settings and persisted, and the daemon reads it back on every
announcement, so one write durably silences **every** Stranded banner for **every** board on the
machine, across restarts, without touching a board or the secret file (ADR.md entry 58). The
Master switch carries the same weight, aimed the other way: `enabled: false` through `settings`
is merged and persisted exactly like `bannerLevel: 'off'` is, and it durably stops the whole
pomodoro loop — the current interval is cleared Rollover-style and nothing new can start —
until someone flips it back, again without touching a board or the secret file. It does not
reach the round-banner level: `bannerLevel` and `enabled` are independent keys in the same
settings document, so a write that silences one leaves the other exactly where it was, and
Stranded's safety net keeps ringing whether or not pomodoro itself is on. The same-origin write
check stands in front of all of it.

#### `prune` is the one cookie-reachable write that destroys something

It is on the list with its eyes open (ADR 71). `POST /api/store/prune` deletes every board older than
a window the request names, documents and emitted pages together, plus any shared asset
no surviving page or asset still names. It is admitted not because it reaches less than
`submit` — it reaches further — but because the control that fires it lives in the index
page's settings panel, and that page is exactly a browser holding only the cookie;
requiring the secret would make the one surface the design names unable to use it. What
still stands in front of it is the rest of the gate: the `Host` check, the same-origin
write check, and a cookie derived from the local secret that rotating the secret revokes.
The same holder can already read every question, answer and snapshotted source file in
the archive, so this is not a credential the archive was being protected from. There is
no automatic prune anywhere — nothing sweeps on read, at daemon start or on a timer — so
nothing deletes a board unless someone clicks.

#### Guessing a board URL

Board ids are 16 random bytes — but that entropy is not what
protects the board. Every route requires a credential, reads included, so a guessed id
buys a refusal rather than a page. The id's unguessability is defence in depth behind that
gate, never the gate itself; nothing you can bookmark carries a credential.

#### Content injection through rendered material

Markdown, code and file content is escaped
in both HTML text and attribute positions. Since `ADR.md` entry 62 that content passes
through two vendored third-party engines first — `marked` tokenizes markdown, `prismjs`
tokenizes code — but neither is trusted to emit anything: both are used as *tokenizers*
only, and `src/markdown.mjs` and `src/render.mjs` walk the resulting token trees and do
every escape themselves, exactly as they did before a parser was vendored. Raw HTML in a
markdown source file therefore still renders as text, never as markup. The engines are
pinned by sha256 with an offline digest check, so the bytes that run are the bytes that
were reviewed. HTML stages render inside an iframe with
`sandbox="allow-scripts"` and no `allow-same-origin`, so the stage's browsing context is
cross-origin from the daemon's own and `contentDocument`/`contentWindow` are unreachable
from the parent; an isolation check asserts the parent ignores hostile messages that carry
a correct origin. `html` is the one kind whose `source` may name a file rather than only
carrying markup by value (`ADR.md` entry 7), and it gets no extra footing for it: whether
the markup was typed into the request body or read off disk by the daemon, it is
agent-authored and untrusted either way.

#### Third-party code executing in the board's own origin

A board with a diagram on it loads mermaid — a real, third-party JavaScript engine that runs
in the board page's OWN origin, not inside a sandboxed iframe: it can see `#board-data` (every
answer and comment on the board) and, since `connect-src 'self'` admits it, it can POST a
submit under the session cookie. That is a materially different trust boundary than the
vendored `marked`/`prismjs` above, which never execute at all — they are used purely as
tokenizers, walked and escaped by hand. Worth pricing on its own terms rather than folding into
the paragraph above.

What it runs on is the agent's to write. A diagram's source reaches the engine in that origin from a
board's own diagram, from a stage that asks the board to draw one (below), from a graph drawn into a
saved go page or landing, and on a mission's front page, which draws the first graph of its go page
(`src/front-page.mjs`) under the same cookie a board page holds. What keeps the source inert there is
the engine's own `strict` level, which binds no script to a node and cleans the drawing before handing
it over. It is the engine's default and nothing here sets `securityLevel`, so nothing here can loosen
it: a directive inside a source that names it is ignored by the engine, and a stage's config passes a
list that leaves it out. `test/check-front-page.mjs` holds that for the front page,
`test/check-round-download.mjs` for a saved page and `test/check-mermaid-stage.mjs` for a stage.

mermaid 11.16.1 — upstream's own single self-contained IIFE build, `dist/mermaid.min.js`, not
the ESM entry — is vendored at `src/vendor/mermaid/mermaid.min.js`, byte-identical to the npm
publish and digest-pinned in `test/fixtures/vendor-manifest.json` alongside every other
vendored file (`ADR.md` entry 62's manifest, extended to a third package). `src/assets.mjs`
serves it as a third content-addressed sibling asset, named the same way the script and
stylesheet already were (ADR 70) — though loaded on demand rather than referenced in every
page's markup: `src/ui.mjs` inserts a classic `<script>` element for it only when a board
actually has a diagram, so a board with none never fetches it. `CSP_CLAUSES`
(`src/render.mjs`) now reads `script-src 'self' 'unsafe-inline'` and `font-src data:` —
narrowed from the CDN host `font-src` used to admit, kept only for an artifact's own
inline `data:` font — no clause on either
`CSP` or `INDEX_CSP` names an external host any more. This used to be different: the engine was
`import()`-ed at runtime from `cdn.jsdelivr.net`, version-pinned but not byte-pinned (a dynamic
`import()` cannot carry an `integrity` attribute), so a compromised jsdelivr could have served
different bytes at that exact path and reached read-every-board plus forge-an-answer on every
board rendered after it. Vendoring closes that: the bytes that run are the bytes recorded in
the manifest, checked with no network by `test/check-vendor-digest.mjs`, which also loads the
real vendored file into a Node `vm` context and calls into it, not just hashes it.

Be precise about what changed and what did not. The engine still executes in the board page's
own origin, with the same reach it always had — that has **not** changed, and this is not a
hole that closes, only one it no longer leaves open to whoever can serve a path on someone
else's CDN. What changed is narrower: the bytes are now fixed, local and digest-checked, rather
than fetched live from a host nobody here controls.

An `html` stage draws its diagrams with the same bytes, and no external host was let back into
`script-src` for it (ADR 108). On a served board a stage that names the `mermaid` class is given the
engine as a script of its own: the policy it inherits still reads `'self'` as the board's, so the
engine runs inside the sealed frame, with a stage's reach and no more. In a board opened from disk no
frame may load a `file:` script, so the stage posts its source to the board page, which draws it in
its own origin and posts the drawing back. That request is agent-authored like every message on the
channel: its shape, count and size are checked, two keys of its config pass (`theme` and
`themeVariables`), and the reply goes to the frame that asked. A library an artifact names by web
address still loads nothing.

`'self'` is what admits every sibling — script, stylesheet and the mermaid engine alike — on
both surfaces a page can be read on: served, the origin is the daemon's; opened from Finder,
Chrome's origin for a `file:` document is `file://` and a sibling `file:` URL matches it. It
admits exactly one route, `GET /b/<name>`, which serves nothing but a file in `pages/` whose
name matches `(ui|styles|mermaid)-<16 hex>.(js|css)` — an anchored pattern, checked where the
name becomes a path (`src/store.mjs`), so no name off the wire can escape that directory or
reach anything else in it. Planting a script there needs write access to the store, which is
the "any process running as you" boundary — see [Not defended, by
design](#not-defended-by-design). `'self'` is deliberately not widened to a bare `file:` scheme
source, which would also make an archive work but would let an archived board's untrusted
`html` stage — it inherits the page's policy through its `srcdoc` — pull any script off the
reader's disk. A mock saved as its own file is held to the same line by a policy of its own: see
[A mock saved as its own file](#a-mock-saved-as-its-own-file).

`script-src` and `style-src` both also carry `'unsafe-inline'`, and in `script-src` it is
load-bearing, not laziness: the theme boot script (`src/theme.mjs`'s `themeBootScript`) is an
inline `<script>`, run ahead of the referenced stylesheet so the page never paints the wrong
theme for a frame, and there is no way to keep it inline without the clause that admits it. So
the CSP does **not** stop an injected inline `<script>` on a board page — the escaping described
above is what does that. `'unsafe-inline'` in `script-src` means the CSP was never the thing
carrying that particular weight.

#### The agent answering its own question

The `choose-between-rendered-variants` widget
gives each option a rendered block, and that block may be an HTML stage — an iframe running
script the *agent* wrote, inside or beside the control the *reviewer* uses to decide. So the
stage is given no way to reach that decision, wherever it is drawn:

- **In a page's flow** (a question on a go page or a landing) it sits inside the option's card.
  There the iframe is `pointer-events: none`, and the selecting click lands on the card in the
  parent document.
- **On a question's own page** it is live, beside the question (ADR 174): the reviewer scrolls it,
  uses it and comments on it. The pick is the option's button in the board's own document, and
  nothing done in the stage reaches it.
- **At full size** it is live too, and Pick is a button in the board's own bar (ADR 181).

No stage-to-parent message can select anything in any of the three. One message comes near it at full
size: a frame holding the focus may send a navigation key, and an arrow changes the picture in view,
so the option Pick stands for (ADR 172). A stage's script could send one as the pointer comes down on
Pick, so Pick does nothing for a moment after a frame's key changed the picture.

The distinction this rests on is the one that is easy to lose: validating a message's origin and
re-deriving its frame from the live DOM proves only that *a stage* sent it, never that *a human* did.
A stage may propose (open the comment box on a part of itself, turn to another picture); it may never
decide. The reviewer writes and adds the comment, and no message changes what is written, or touches a
comment already queued (`PROTOCOL.md`, "Shape validation"; ADR 186). A comment on a part the stage's own
script draws is found on the page's word, since the board never runs that script: a forged submit can put
one under any name on a stage that runs a script, never on another block or on a stage with none.

#### The one outbound path a stage has

A link inside a stage is handled by the board, not by the frame (`ADR.md` entry 113): an
in-page `#anchor` scrolls inside the frame, and an `http`/`https` address is posted to the
board page as a `link` message, which the page opens in a new tab **at once**. That message is
the only way anything a stage supplies ever leaves the machine, so the page validates before it
opens: at most 4096 characters, **parsed** by `new URL` rather than pattern-matched, `http:` or
`https:` only, and accepted only from a genuine stage (origin `null`, then `event.source`
re-derived from the live DOM), like every other message on that channel, and only while that
stage's frame holds the page's focus. Every other scheme
(`javascript:`, `file:`, `data:`, a relative path) opens nothing and navigates nothing.

The tab is opened by the board page rather than from inside the frame: the sandbox keeps
`allow-scripts` alone (no `allow-popups`), so the frame cannot open one at all, and
`window.open(href, '_blank', 'noopener')` is what stops the opened page reaching back through
`window.opener` into a board that holds every answer on it. The reviewer's click inside the
frame gives the frame the focus and the ancestor document its user activation, so this is an open
the popup blocker lets through.

The blocker alone does not tell that click from a script's own `link`: a press anywhere activates the
page for up to five seconds. The focus rule refuses a frame that does not have the focus. Two ways
stay open, one tab for each press. A frame that takes the focus by its own script, within the seconds a
press on the board lends, can open one. So can the script of the frame that has the focus, on a press
that was on no link; full size and Show give the picture or the step on screen the focus, so that its
keys work. Refusing every link for those seconds would close the first, and was turned down: a link
clicked soon after a press on the board would do nothing, and say nothing of why.

**The risk this accepts**: an address is a channel. A hostile stage script can read nothing
outside its own document, but it can compose `https://evil.example/?d=<whatever the artifact
itself carries>`, dress it as an ordinary link, and have that address open on the reviewer's
click, or on another press as above, before they read where it went. The address is not shown or confirmed first, by decision:
Chrome's own hover bubble already names a link's target, and the artifacts this board shows are
the ones its own agent authored. A strip showing the full address with Open and Dismiss was
built and reverted for that reason; what it cost was one extra click per link. `PROTOCOL.md`,
"Links inside a stage", carries the shapes and the validation rules.

#### A mock saved as its own file

Download on a mock at full size, and Download round on a round that is one mock drawn full page,
save the mock's own source as a page, scripts included (`ADR.md` entry 154). This is the one
place agent-authored script leaves the sandboxed stage: the saved file runs it wherever the
reader opens it, with no sandbox and none of the board's policy. It is a reader's deliberate
act, and the file is as trusted as the session that wrote the mock.

What the board still holds for that file:

- **No reach into the disk it is opened from.** A page opened from disk is a `file:` document,
  and Chrome and Safari let one load any other `file:` address as a classic script or an image
  (they refuse it `fetch`). Unchecked, a saved mock's script could run any script-shaped file on
  the reader's disk and probe which paths exist. Every saved mock therefore opens on a meta
  policy, right after its charset line and ahead of every script in the file, the diagram engine
  included: `default-src 'unsafe-inline' https: data: blob:`. It names no `file:`
  source and no `'self'`, which at a `file:` origin would match the disk, so a `file:` script,
  image, stylesheet or frame is refused, as an archived stage is refused the same reach above.
  It admits no `eval`, as the board's own page policy admits none in a stage. A mock can add a
  policy of its own but cannot loosen this one: policies only narrow each other.
- **Never drawn at the daemon's origin.** The tab hands the file to the browser as a blob at the
  daemon's own origin. A mock's blob is typed `application/octet-stream` and dropped after a few
  seconds, so a browser sent to its address saves it and does not render it there, where its
  script would hold the reader's cookie. A round's file, which holds no script, stays `text/html`.
- **Nothing of the board in it.** No address of the daemon, no stage script, no credential: opened
  anywhere, the file cannot name the board, and a request it makes to the daemon arrives with
  `Origin: null` and no cookie.

What it does not stop: a script in a saved mock sending what that page itself holds to an
`https:` host. The policy admits `https:` so that a library a mock names by web address still
loads; `http:` addresses are refused, a server on the reader's own machine included. A question
round's file, the one that carries picks and comments, admits no script at all.

#### A go page or a landing saved as its page

Download round on a round its post named a go page or a landing writes the page itself into the file
(`ADR.md` entry 180): each stage's markup stands in the document, in a declarative shadow tree, and
not in a sandboxed frame. Its scripts, inline handlers and `javascript:` addresses are removed first,
and the file's own policy admits no script, no form, no `<base>` and no request (`default-src 'none'`,
with inline styles and `data:` images, fonts and media), so what a copy with a gap in it would still
hold could not run or send anything. A link in it is an ordinary link and opens on a click.

#### Your review content at rest

The store and the daemon logs are owner-only (0700); the
logs carry your own questions and answers, so they get the same posture as the store.

What you have typed and not sent is not in the store. It stays in the browser you typed it in
(ADR 175; `PROTOCOL.md`, "Unsent answers"): picks, notes, queued comments and an open comment box in
`localStorage`, pasted pictures in IndexedDB, as plain text and plain bytes. The daemon sees none of
it before Send. Each address keeps its own, so what was typed at the away name lies on the device it
was typed on, under that name, and at `127.0.0.1` under that address and this port, where another
server on this Mac cannot read it as it can the cookie. It goes when its round is sent, when an amend
changes the question it answers, or when the browser holds over 2,000,000 characters or 200 MB of
pictures, other boards' oldest rounds first. No age ends it, and a board's page does that deleting,
so a browser that never opens one again keeps what it has.

**Signing out does not clear it.** After the secret changes, or `off`, the board is closed to that
browser, and what was typed there is still in its profile for anyone who uses the profile. Clearing
the browser's data for that address removes it.

### Known and unclosed

Real holes, not chosen ones. Nothing below is defended today; each is here because a
reader deciding whether to install should price it.

**The payload is signed at install time and unverified at launch.** `bin/launcher.c`
`execve`s node against `Contents/Resources/bin/daemon.mjs` and checks nothing about it
first; `codesign --verify` runs only when a human re-runs `install.sh`. Those Resources
files are writable by you, and TCC matches the *main executable's* signature alone (its cdhash,
or the certificate that made it) — so editing one leaves that unchanged, triggers no
re-prompt, and the edited code runs under the grant the original earned. The signature is a build-time record, not a runtime
gate. A payload digest compiled into the launcher and checked before `execve` would close
this; it is **not implemented, and not planned** — the risk is accepted as it stands.
Do not read it as a fix in progress.

**A sign-in runs a script the bundle does not sign.** The command `GET /signin/<token>` starts is a
child of the daemon, so it runs under the daemon's TCC identity, and the script lives under `~/.claude`,
writable by any process running as you, one TCC has refused included. The headed Chromium it opens
runs under the same chain, with the Google and BankID pages it loads. A process TCC has refused can
read the secret too, so it can rewrite the script, mint a link, follow it, and run its own code under
the Documents grant with no restart. That is the reach of the payload entry above by a shorter road.
Unlike that entry this one is **open, not accepted**: whether to accept it or to start the sign-in
outside the bundle's identity is undecided. Starting the sign-in from a separate launch agent with no
grant would close it; it is not implemented.

**`DYLD_INSERT_LIBRARIES` on the launcher's own load is untouched by any of this.** The
`execve`-built environment governs what the launcher hands *node*; it has no say over
what launchd hands the *launcher*, one hop earlier, because dyld reads its own family of
variables while loading the launcher's image, before a line of `main()` runs (QUIRKS.md).
Closing this needs hardened-runtime signing (`codesign --options runtime`), which carries
its own entitlement and TCC consequences.

**Any other HTTP server on your machine, whatever port it listens on.** Cookies are not
scoped by port (RFC 6265 §8.5) and `SameSite` is not port-aware — a "site" is a scheme plus
a host, so every port on `127.0.0.1` is the same site. If you authorize a board and then
visit `http://127.0.0.1:3000` in the same browser — your own dev server, a notebook kernel,
a container you published on loopback — that server receives the `cb_session` cookie on a
plain navigation (and `cb_tap`, worth the lists, the front pages and the board pages they name), and can replay it here to read every board, answer any open round, and — via
`POST /api/pomodoro/settings` with `bannerLevel: 'off'` — durably switch off every Stranded
banner on the machine, which is the whole notification safety net that feature exists to be. The
same replay can just as durably switch pomodoro itself off — `enabled: false` on the same route —
clearing whatever interval is running and refusing every one after it until a human flips the
Master switch back; it cannot silence `bannerLevel` in the same stroke, since that is a
different key the write never touches. Neither ever touches the secret file, so this sits
*outside* the "any process running as you" boundary further down: a container that cannot read
your home directory can still do it.

Nothing here closes it. The daemon cannot tell a replay from the browser it minted the
cookie for, and while the index lives at `/` on `127.0.0.1` the cookie is scoped to every
port on that host. Cookies *are* scoped by host, so serving boards from a name of their
own (`isLoopbackHost` already admits `*.localhost`) would scope `cb_session` away from
`127.0.0.1:3000` — at the price of an `/etc/hosts` line on Safari and broken bookmarked
board URLs. That has not been done. The away name has the same exposure to
anything else served under that name, on any port, over https alone since the cookie is `Secure`
there; the value is the same on both, so one taken there works here too, and the other way round.
What is done instead is bounding it:

- **there is no expiry bound.** The cookie's value is
  `HMAC(secret, "claude-board/session/v1")`, the tap cookie's the same under `claude-board/tap/v1` —
  constants with no timestamp in them — and
  `SESSION_MAX_AGE_S` appears only as a `Set-Cookie` attribute, which instructs an honest
  browser's jar and constrains nothing about a value already copied out of it. That attribute is
  400 days and is renewed on use (ADR 159), so the jar of a browser you use never lets go of it
  either. A leaked cookie stays valid until the secret is rotated, and the secret is never rotated
  automatically;
- a cookie-authenticated request must also look same-origin (`Origin` / `Sec-Fetch-Site`),
  which stops a *web page* on another origin using it through your browser. It does not
  stop the case above, because a local process sets its own headers;
- rotating the secret revokes every cookie: on the next *request*, since the daemon re-reads the
  secret per request rather than at startup, and on every event stream already open, on this Mac
  and away, within one heartbeat (15 s), which judges the credential the stream was opened with
  again, the secret header as well as the cookie. A round posted inside those seconds can still
  reach it. A secret file that is missing or empty ends a stream at its second heartbeat, so one
  read halfway through being replaced ends none. What a rotation does **not** end is an in-flight
  `/wait`, which only the secret opens: it still returns its packet, or runs out. If you are
  rotating because the secret itself leaked, restart the daemon too —
  `launchctl kickstart -k gui/$(id -u)/claude-board`.
  That restart is also what ends an unused sign-in link: the click holds no credential, so a link
  survives a rotation, or the secret's deletion, until it is used or the daemon restarts.

If you run other services on loopback and this matters to you, use a separate browser
profile for boards.

### Not defended, by design

**Any process running as you.** It can read `~/.config/claude-board/secret` and is
therefore fully trusted by the daemon — it can read every board, answer any of them, and
mint itself a browser credential. This is not fixable at this layer: it is the same posture
as an ssh private key or a shell profile, and every gate above is built on that file
staying yours.

**A hard link into an allowlisted reference root.** The reference boundary is enforced on
`realpath`, which resolves symlinks and is therefore blind to hard links — a hard link is
not a pointer to a file, it is a second, equally real name for the same inode, and nothing
in the filesystem marks one of the two as the original. So `ln ~/Documents/private.md
~/.claude/skills/x.md` puts a file nowhere near an allowlisted root at a path that is, and
a board can then quote it. The one candidate fix — refusing any file with a link count
above one — was rejected because it refuses legitimately hard-linked content
(content-addressed stores, `cp -l`, some backup tools) and there is no test that separates
the two cases. Anything that can create such a link is running as you, and so is already
inside the boundary directly above.

The same escape has a larger consequence for one kind: for `markdown`, `code` and
`mermaid`, "quote it" means the hard-linked file's bytes appear as escaped text or a fenced
diagram. For `html`, quoting it means its markup is what runs inside the sandboxed stage —
still opaque-origin, still under the page CSP, so not a new hole, but a bigger one to fall
into by the same route. That holds on the board. A reviewer who then saves that mock with
Download has its markup in a file that runs unsandboxed wherever it is opened, under the saved
file's own policy and nothing else: [A mock saved as its own file](#a-mock-saved-as-its-own-file).

**A browser extension with host permissions on the profile holding the credential.** It can
read boards and submit as you. `HttpOnly` stops page script, not extensions.

**A process watching `ps` at the instant a tab opens.** Opening a URL puts it in an argument
list, so the handoff token is briefly visible to any process running as you. The mitigation
is that the handoff is single-use and lives for seconds: a watcher has to be polling
continuously *and* win the race against the browser already fetching it, and if it loses it
learns nothing — an already-used token is refused exactly like an expired or invented one.
That is a narrow race, not an eliminated one. It is also inside the boundary above: such a
process could read the secret file instead.

**A sign-in link waiting in a chat transcript.** The link reaches you through a session, so until
it is used its token sits in the Master Chief's chat transcript, on disk and with the model
provider, which is the one place it is not kept out of. Anything on this machine that can read the
transcript can spend it. Away the route asks for a sign-in like any other, so off this Mac a
signed-in browser alone can spend one; a page your browser
renders here can send it a GET, and the `Host` check passes that, so a leaked token needs a second
check: the route refuses a `Sec-Fetch-Site` of another site and leaves the token unspent. A click
from a terminal or a desktop app sends `none` and passes. A link in a web chat reads as cross-site,
gets the spent page and stays good for a click from elsewhere. A browser's own prefetch can send
`none` or `same-origin`, so a `Sec-Purpose` or `Purpose` naming prefetch gets that page too and
spends nothing. The header is the browser's word, so this stops a web page and not a local process.
What spending it buys is a sign-in window you did not ask for, not a session, and a real link that
then reads as spent, where the typed command still works. It lasts until the link is used or the
daemon restarts; there is no clock on it, deliberately (see [The sign-in link](#the-sign-in-link)).

**An archived board.** `pages/<boardId>.html` opens from disk with no credential at all,
with the three shared files beside it (mermaid joined ui/styles, ADR 70); the gate is on
the daemon, not on the archive. Anything that can read that directory can read those
boards, which is the same statement as "the store is owner-only" above.

**Your own devices, while away is on.** Accepted (ADR 158, 159):

- Every device on your Tailscale login may connect and, once signed in, read everything and answer
  everything, a merge or Fire yes included. No device has lesser powers, and none is removed on its
  own: changing the secret cuts off a lost phone, and signs out every other browser with it.
- Whoever holds an unlocked signed-in device can merge.
- Each cookie has one value on both origins and goes to any other http server on the same host, for
  as long as the browser is used ("Any other HTTP server on your machine" above).
- An away tab counts for opening and banners as any tab does: one left open on another Mac means a
  new board raises a banner on this one instead of opening.
- A board page may stay in a browser's storage on the device that read it, and what was typed there
  and not sent does, past a sign-out ("Your review content at rest" above).
- A link's page is shown to whoever holds the link for its 10 minutes, and the first to press its
  button is the one signed in. The link is printed in the terminal that made it.
- `off` does not void a link already made: it works again if `on` follows inside its 10 minutes.
  Changing the secret or restarting the daemon voids it.
- A program running as you can read the secret, turn away on itself and sign any device in: it is
  inside the boundary above.
- The first HTTPS certificate publishes this Mac's and your network's name for good, in the public
  certificate logs, with no way to take it back. Rename the Mac in Tailscale's admin page before the
  first `on` if its name says anything: `on` checks the name you type against Tailscale's before it
  publishes anything.

An `http://127.0.0.1` link an agent typed into a question does not work on another device; every
link the board itself makes does.

**Anything multi-user, or the public internet.** There are no accounts, no second person's powers,
and none are planned. Never expose the port: not by binding it wider, not by a router, not by
Funnel or another public tunnel. The one way in from another device is away, or an SSH tunnel of
your own (INSTALL.md, "Remote review").

**What a board file contains.** Treat the store as you would treat the repository it
quotes, and the allowlisted roots it may also quote.

## How this record is kept

**This file** carries the current posture; **[ADR.md](ADR.md)** and git history carry the
reasoning behind it. Nothing has been released yet, so
there is no per-release security note to keep; `git log` carries the fixes until there is
a tag. The internal review reports behind them stay unpublished: a per-commit adversarial
audit of a pre-release codebase would be a second, staler security narrative beside this
one.

## Reporting

Open a GitHub issue for anything that is not itself exploitable, or use GitHub's private
vulnerability reporting for anything that is. This is a personal project with no support
commitment and no response-time promise.
