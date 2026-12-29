# Installing by hand

A first board to try once `install.sh` has run, then five pieces it cannot do on its own: the
certificate that keeps macOS from asking again after an update, the board manual and the track
skill it writes only when it runs, the skills already on this machine that could route their
questions to the board, the optional session-start hook it never writes, and answering one Mac's
boards from another.

## Your first board

Three steps, from the clone. None changes what `install.sh` installs, which stays the manual
and the track skill.

1. **Run the demo.** `npm run demo` posts the sample board to your daemon and opens it: the
   daemon, the secret and the browser hop work if it opens.
2. **Have your agent show you one page.** In a new Claude Code session, ask:

   ```text
   Build a one-page HTML mock of a settings screen for this project, every style and image
   inline in the one file, and show it to me on the board on its own, nothing else beside it.
   ```

   One html block posted alone is a page board: the page fills the tab, and with `wait: true`
   your comments on it come back to the agent.
3. **Adopt the grill example**, a design interview that posts each round of open questions as a
   board:

   ```sh
   cp -r skills/grill-example ~/.claude/skills/
   ```

   A new session then has `/grill-example`. It is yours to edit; a plugin install copies it
   from its own checkout ([README](README.md), "An example skill").

## A certificate, so an update keeps its access — optional, ask first

Without one, `install.sh` signs `claude-board.app` ad-hoc, and each update that changes the app
is a new app to macOS: it asks for Documents again, and the board answers nobody until someone
clicks. With a certificate named `claude-board-sign` in the login keychain, the app keeps one
signature across updates, so macOS has no new app to ask about. What it risks:
[SECURITY.md](SECURITY.md#a-certificate-that-keeps-the-grant). It costs nothing and
lasts ten years.

**An agent asks before it runs this**, and runs it with the person at the Mac. The commands
make the certificate in a fresh folder only you can read, import it with a key that cannot be
exported and that `codesign` alone may ask to use, and delete the files:

```sh
(
  set -e
  if security find-identity -p codesigning | grep -q '"claude-board-sign"'; then
    echo "claude-board-sign is already there"; exit 1
  fi
  umask 077
  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' EXIT
  trap 'exit 1' INT TERM HUP
  cat > "$dir/cert.conf" <<'CONF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = claude-board-sign
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CONF
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3653 \
    -config "$dir/cert.conf" -keyout "$dir/key.pem" -out "$dir/cert.pem"
  pass="$(/usr/bin/openssl rand -hex 16)"
  /usr/bin/openssl pkcs12 -export -name claude-board-sign -inkey "$dir/key.pem" \
    -in "$dir/cert.pem" -out "$dir/cert.p12" -passout "pass:$pass"
  security import "$dir/cert.p12" -k "$HOME/Library/Keychains/login.keychain-db" \
    -P "$pass" -x -T /usr/bin/codesign
)
```

`/usr/bin/openssl` by its full path: `security` cannot import the file OpenSSL 3 makes by default.
Check that it is there, without `-v`, which hides a certificate macOS does not trust. This one
needs no trust:

```sh
security find-identity -p codesigning    # lists "claude-board-sign" (CSSMERR_TP_NOT_TRUSTED)
```

Then run `./install.sh` at the Mac itself, not over SSH. macOS asks whether `codesign` may use the
key: type the Mac's password and choose **Always Allow** within two minutes. This first signing is
one more new app to macOS, so click Allow for Documents one last time, and for an external disk
when a board first reads from it.

Where the signing fails or nobody answers in time, `install.sh` stops with the cause and exits 1,
and the board keeps running as it was. Run it again.

**Going back:** delete the certificate with its key and install again. The app is signed ad-hoc
as before, and macOS asks once more. `uninstall.sh` leaves the certificate in place.

```sh
security delete-identity -c claude-board-sign
./install.sh
```

## Refreshing the board manual and the track skill

`skills/claude-board/SKILL.md`, the manual for the `ask` tool, is copied to
`~/.claude/skills/claude-board/SKILL.md` by step 6 of `install.sh`, and to
`~/.agents/skills/claude-board/SKILL.md` when Codex is installed. The same step writes
`skills/track/SKILL.md`, the skill for `bin/track.mjs`, to `~/.claude/skills/track/SKILL.md`
and `~/.agents/skills/track/SKILL.md`, with every `@TRACK@` replaced by the command as this
Mac runs it: the node the install pinned and this clone's `bin/track.mjs`. The copies are
what the agent reads (Claude Code and OpenCode the first, Codex the second), so editing the
clone changes nothing on a machine that already installed. Re-run `install.sh`, or copy the
manual by hand:

```sh
cp skills/claude-board/SKILL.md ~/.claude/skills/claude-board/SKILL.md
cp skills/claude-board/SKILL.md ~/.agents/skills/claude-board/SKILL.md   # Codex
```

The track skill takes `install.sh`: a plain copy keeps `@TRACK@`, which runs nothing.

Make the edit in the clone: a reinstall overwrites the installed copy rather than
preserving it. `test/check-install.mjs` asserts the manual's copy is byte-identical, and the
track skill's the clone's with only its command written in.

Which copy is the install's is read off the marker line each file opens with (`<!-- Copied
by install.sh from the clone's skills/<name>/SKILL.md`). A `SKILL.md` at either path
without it is a personal skill of the same name: `install.sh` leaves it byte for byte and
warns, and `uninstall.sh` leaves it too. To install the board's skill there, move yours away
and run `install.sh` again.

## Routing existing skills to the board — optional, ask first

The manual's description fires on a mock to hand over for a reaction, and on questions only
where a session's own rules send them to the board. This section is for a skill that should
*always* ask on the board, and whose own prose still routes it to the terminal.

**Everything below is read by an agent, and the first write happens after step 2's answers
come back.**

### Step 1 — inventory, read only

Find the callers under `~/.claude` that put more than one question to the user in a run:
`skills/*/SKILL.md`, `commands/*.md`, `agents/*.md`, matching on `AskUserQuestion` or on
prose describing an interview, a review round, or a set of options.

Four exclusions, each of which makes an edit worse than no edit:

- `~/.claude/skills/claude-board/` and `~/.claude/skills/track/` — `install.sh` overwrites
  the copies it wrote on every run. Edits there are lost without a word. The clone is where those files
  change.
- Anything under `~/.claude/plugins/` — a plugin update overwrites the edit the same way,
  and the reader did not author the file.
- A caller that runs unattended (a cron line, `claude -p`, CI). The board refuses a headless
  session by design, so routing one there converts a working run into a fallback path.
- A caller whose whole interview is a lone follow-up or a yes/no. One question gains
  nothing from a board's widgets, and the edit adds a copy to drift.

Report the survivors as a list — path, what each asks, how many questions in a run — and
stop.

### Step 2 — the round

Put the decision on a board, the same shape the callers are being migrated to. Four
questions, each carrying a recommended answer and the reason for it, with the candidate
files themselves as the context beside them:

1. **Which callers route to the board?** Multi-select, one option per survivor. Recommend
   the ones that fan out three or more questions in a single interview; a two-question
   caller is a judgement call, not a default.
2. **How deep does the edit go?** Single choice. Recommended: a pointer line and nothing
   else — the caller names the board, the manual keeps the mechanism. The alternatives are
   rewriting the interview into rounds (more work, more drift surface) and adding an
   explicit off-board sentence per caller (the manual already covers the fallback).
3. **Which of these ever run with nobody watching?** Multi-select over the same list, so a
   caller the inventory could not classify is confirmed by the person who wrote it rather
   than guessed at. Anything selected here drops out.
4. **What is the undo?** Single choice. Recommended: `git init` in `~/.claude` and one
   commit before the first edit. Alternatives: a timestamped copy of the directory, or
   already version-controlled. There is no answer that means "no undo" — the edits change
   the reader's own files, outside any repo this project owns.

### Step 3 — the edit

**The edit is a pointer, never a copy.** Name the board, hand the mechanism to the manual:

> Questions go on the board. **Read the `claude-board` skill for the call, the block kinds,
> the widgets, the packet and the fallback** — that skill is the protocol.

A widget list, an argument name, a block kind or a packet field written into a caller is a
second copy of the manual, and it drifts the first time the protocol moves.
`skills/grill-example/SKILL.md` in the clone is a caller written to this rule; copy its
shape rather than inventing one.

Three files, then show the diffs and wait for a yes before the next three. A caller that
turns out mid-edit to be a yes/no in disguise goes back on the excluded list instead of
through.

### Verifying

Skill descriptions load when a session starts, so an edited caller is not live in the
session that edited it. Start a fresh one, run one edited caller, and confirm the round
lands on the board and the packet comes back. Then revisit the excluded list once: an
exclusion that was wrong is cheaper to fix now than after the reader has forgotten the
inventory.

### Undoing

Whatever step 2's question 4 answered — `git checkout` in `~/.claude`, or restoring the
copy. `uninstall.sh` leaves these callers alone; it did not write them.

## The session-start hook — optional, ask first

A `SessionStart` hook that starts a pomodoro work interval when a Claude Code session
starts. The board works without it; it only decides whether the timer starts itself or
waits for the index page's switch. Both defer to the board's own **Pomodoro timer**
switch in its settings panel: with that off — and off is the default (ADR 105) —
`ensure` is refused by the daemon and this hook starts nothing, hook installed or not.

**Ask before applying it.** Put a yes/no question to the reader on the board, as a round of
one (`AskUserQuestion` only while the board is down) —
"Install the SessionStart hook that starts a pomodoro when a Claude Code session starts?"
— and edit `~/.claude/settings.json` only on a yes. On a no, stop here: the rest of this
section is the yes branch, and nothing else in the install depends on it.

Hand-applied because `install.sh` never reads or writes `~/.claude/settings.json`, which
is not this repo's file, and there is no `claude hooks` CLI to shell out to — so the
reader's own settings are the one file an agent touches here.

Safe to run on every session: `POST /api/pomodoro/ensure` starts a work interval only
when no timer exists at all. A running, paused, or mid-break timer is left exactly as
it was, so a second session, a `/clear`, or a resume is a no-op (proved in
`test/check-http.mjs` and `test/check-install-doc.mjs`) — and so is every call while
the board's Pomodoro timer switch is off.

## The entry

```json
{
  "type": "command",
  "command": "[ -n \"$CLAUDE_BOARD_NO_POMODORO\" ] && exit 0 ; (curl -s -m 2 -X POST -H \"x-claude-board-secret: $(cat \"$HOME/.config/claude-board/secret\" 2>/dev/null)\" \"http://127.0.0.1:${CLAUDE_BOARD_PORT:-7391}/api/pomodoro/ensure\" >/dev/null 2>&1 &) ; exit 0"
}
```

Keep the shape exactly, every part of it load-bearing:

- `[ -n "$CLAUDE_BOARD_NO_POMODORO" ] && exit 0` first, ahead of the `curl` and ahead of
  reading the secret, so an unattended session never reaches the daemon at all. Nothing in
  a `SessionStart` payload gives that session away — `source` is `startup` for a
  `claude -p` one-liner exactly as for a real one, and TTY detection is no help either
  since the payload arrives on stdin and stdout is captured, so both are pipes when a
  person *is* sitting there. So the caller declares itself instead (ADR.md entry 68). An
  empty value counts as unset, which is how a shell that already exports it opts a single
  command back in.
- Secret header from `~/.config/claude-board/secret`. A browser reaches `ensure` on the
  session cookie alone, but this is a shell `curl`, which holds no cookie: the secret is
  the only credential it can present.
- `${CLAUDE_BOARD_PORT:-7391}` matches `src/handoff.mjs` `DEFAULT_PORT`.
- `-m 2`, backgrounded `(… &)`, and `; exit 0` so no daemon state — down, wedged, no
  secret file, connection refused — can delay or fail a session start.
- `>/dev/null 2>&1` because `SessionStart` stdout becomes `additionalContext`.

## Marking a session unattended

The guard does nothing until something sets the variable, and the hook has no way to work
out for itself which sessions those are. So whatever starts a session with nobody in front
of it sets the variable in that session's own environment: a cron keepalive, a scheduled
agent, a script warming a session up. A crontab line takes it as an ordinary command
prefix:

```sh
0 5 * * * CLAUDE_BOARD_NO_POMODORO=1 claude -p "Respond with hello"
```

Left unset, those sessions start a work interval each time they fire. The cost is not the
stray interval itself but what it does to the real day: `ensure` leaves an existing timer
alone, so the reader's first actual session finds the 05:00 cron's interval already
running, most of it spent while they were asleep.

## Applying it: append, don't replace

`hooks.SessionStart` is an **array of matcher groups**, each with its own `hooks`
array, and a real `settings.json` already carries hooks from elsewhere. A top-level
`"SessionStart": [ … ]` key pasted over it clobbers every hook already there.

Append the entry to the `hooks` array of a group that applies to every session
(`"matcher": "*"`, or empty/absent). If no such group exists, append a new matcher
group without touching the existing ones. If there's no `SessionStart` key at all, add
the whole block:

```jsonc
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "…existing, untouched…" },
          { "type": "command", "command": "…the entry above, verbatim…" }
        ]
      }
    ],
    "PreToolUse": [ /* … untouched … */ ]
  }
}
```

## Verifying

Start a new session, then:

```sh
curl -s http://127.0.0.1:7391/api/pomodoro | node -e 'process.stdin.once("data",d=>console.log(JSON.parse(d).timer))'
```

(add the secret header when calling from outside a session — PROTOCOL.md "The local
secret"). Expect a `work` phase timer with a future `deadline`. A second session or a
`/clear` must not move that deadline; if it does, something is calling a route other
than `ensure`. With the board's Pomodoro timer switch off, expect `timer: null`
instead — `ensure` refuses while it is off.

For the guard, run the command itself rather than starting a session:
`CLAUDE_BOARD_NO_POMODORO=1 bash -c '<the command above>'` must leave `timer` exactly as
it found it — `null` if there was none.

## Removing

`uninstall.sh` doesn't touch this hook — it didn't install it. Delete the entry from
`~/.claude/settings.json` yourself.

## Remote review: answering another Mac's boards

For when the agent runs on one Mac (the remote Mac, a Mac mini say) and you sit at another
(your Mac, a MacBook say), driving the sessions over SSH. The remote Mac's daemon still
listens on its own loopback only; your Mac reaches it through the SSH connection you already
open, and your browser shows it at `http://localhost:7392` (ADR 118).

For a phone, or for Macs on one Tailscale network, there is a shorter way with no SSH: README,
"Reading the board from your phone or another Mac".

### On the remote Mac

claude-board installed as usual (`install.sh`), Remote Login on (System Settings, General,
Sharing), and the clone at `~/Documents/claude-board`, or wherever
`CLAUDE_BOARD_REMOTE_DIR` below says. `node` may be an nvm shell function: the helper runs
`bin/authorize.mjs --print` there through an interactive login `zsh`, which loads `~/.zshrc`.

### On your Mac

A clone of this repository, for the helper; `install.sh` is not needed for it. One line in
`~/.ssh/config`, under the remote Mac's host entry:

```
Host mini
  HostName mini.local
  LocalForward 7392 127.0.0.1:7391
```

`7391` is the remote Mac's daemon port (its `CLAUDE_BOARD_PORT`, if it set one); `7392` is
the port on your Mac, and differs so your Mac's own board keeps 7391. Reconnect the SSH
session; `curl -s localhost:7392/api/health` then answers `{"ok":true,...}`.

Tell the helper which host that is, in your shell profile:

```sh
export CLAUDE_BOARD_REMOTE_HOST=mini
```

Overrides, each with its default: `CLAUDE_BOARD_REMOTE_PORT` (7392, the left side of the
`LocalForward`), `CLAUDE_BOARD_REMOTE_DIR` (`~/Documents/claude-board` on the remote Mac),
`CLAUDE_BOARD_REMOTE_SSH` (`ssh`) and `CLAUDE_BOARD_OPEN_CMD` (`open`).

### Log in, then open boards

From the clone on your Mac:

```sh
npm run remote -- login                              # your browser, logged in to the remote board
npm run remote -- open http://127.0.0.1:7391/b/<id>  # a board URL the agent printed
npm run remote -- open <id>                          # or just its id
```

`login` mints a one-time handoff on the remote Mac over SSH and opens it at
`localhost:7392`, landing on the remote Mac's board index; pin that tab. `login <id>` lands on
one board instead. A URL the agent prints names the remote Mac's own address, which on your
Mac is your own board: `open` rewrites it to `localhost:7392`. A round waiting for you shows
up as a new board in the pinned index tab and as the session in your terminal stalling on
`ask`.

**Log in once**: the login is the board's session cookie, renewed each time you use the board, and
it lasts 400 days past the last use (ADR 159). When a tab says it is not authorized, run `login`
again.

### Limits

- **The tunnel must be up.** It rides the SSH session carrying the `LocalForward`; close
  that session and `localhost:7392` goes dark. The helper says so rather than opening a dead
  tab.
- **The remote Mac must be logged in.** The daemon runs in the user's login session. After a
  reboot with automatic login off (FileVault forces it off), nothing answers until someone
  logs in there; Screen Sharing is enough.
- **Banners stay on the remote Mac.** Notifications are shown where the daemon runs; your
  cue is the pinned index tab and the stalled session.
- **Keep your own board on `127.0.0.1`.** Cookies are not port-scoped, which is why the
  remote board lives under `localhost`: the two logins sit under different hosts and
  neither logs the other out. Browsing your own board as `localhost:7391` would put both
  under one host and one cookie name.
