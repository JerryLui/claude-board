# Architecture Decision Record

Entries live one per file in [`.agents/adr/`](.agents/adr/), numbered `NNNN-slug.md`. This file is
the index; read it, then open only the entries you need.

An entry is here because reversing it costs something real, a future reader would find it
inexplicable, and a genuine alternative was on the table. All three, or it is not a decision
record: a small decision is not recorded more briefly, it is not recorded. A superseded entry is
**deleted** rather than kept with a status — git holds the trail. Numbers are never reused, so
gaps are normal and an `ADR.md entry N` reference can never come to mean a decision other than
the one it was written against. A reference to a deleted entry is repointed at the entry that
superseded it, or dropped when nothing did.

Rejected alternatives and the reasoning behind an entry live in `DESIGN.md`, which the entries
link where it is worth reading.

| # | Decision | Date | Relations |
|---|---|---|---|
| 1 | [Theme selection is client-side only](.agents/adr/0001-theme-selection-is-client-side-only.md) | 2026-07-30 | narrowed by 164 |
| 3 | [References resolve inside a configured allowlist, not only `cwd`](.agents/adr/0003-references-resolve-inside-a-configured-allowlist-not-only.md) | 2026-07-30 | accepted |
| 4 | [Every command falls back off the board, `/grill` included](.agents/adr/0004-every-command-falls-back-off-the-board-grill.md) | 2026-07-31 | narrowed by 55 |
| 5 | [This repo ships the protocol, not its callers](.agents/adr/0005-this-repo-ships-the-protocol-not-its-callers.md) | 2026-07-31 | narrowed by 102 |
| 7 | [An `html` block may name a file, but only a whole one](.agents/adr/0007-html-block-may-name-a-file-but-only.md) | 2026-08-04 | amended by 121 |
| 8 | [The daemon owns the pomodoro clock](.agents/adr/0008-daemon-owns-the-pomodoro-clock.md) | 2026-08-04 | narrowed by 67 |
| 11 | [The repo ships one caller-facing file: the manual](.agents/adr/0011-repo-ships-one-caller-facing-file-the-manual.md) | 2026-08-04 | narrowed by 102 |
| 13 | [The daemon's environment is baked into the launcher, not the plist](.agents/adr/0013-daemon-s-environment-is-baked-into-the-launcher.md) | 2026-08-04 | accepted |
| 14 | [The launcher is compiled from a staged copy; the stamp covers the binary](.agents/adr/0014-launcher-is-compiled-from-a-staged-copy-the.md) | 2026-08-04 | accepted |
| 15 | [The daemon's own code is staged into the signed bundle](.agents/adr/0015-daemon-s-own-code-is-staged-into-the.md) | 2026-08-04 | accepted |
| 19 | [The pomodoro notification is posted by the bundle, not by osascript](.agents/adr/0019-pomodoro-notification-is-posted-by-the-bundle-not.md) | 2026-08-05 | narrowed by 56 |
| 20 | [The cue is a bare name, so macOS owns the cue](.agents/adr/0020-cue-is-a-bare-name-so-macos-owns.md) | 2026-08-05 | accepted |
| 22 | [The stage lens may record a pick](.agents/adr/0022-stage-lens-may-record-a-pick.md) | 2026-08-05 | narrowed by 174, 181 |
| 26 | [A question's context is prose under the prompt](.agents/adr/0026-question-s-context-is-prose-under-the-prompt.md) | 2026-08-06 | comment half superseded by 28; narrowed by 174 |
| 28 | [Only the rendered kinds can be commented on](.agents/adr/0028-only-the-rendered-kinds-can-be-commented-on.md) | 2026-08-06 | supersedes the comment half of 26 |
| 30 | [The tab mark stays amber; a numeral replaces the inverted tile](.agents/adr/0030-tab-mark-stays-amber-a-numeral-replaces-the.md) | 2026-08-06 | relates to 173 |
| 32 | [A rendered page reaches the board as a snapshotted stage, not a framed served file](.agents/adr/0032-rendered-page-reaches-the-board-as-a-snapshotted.md) | 2026-08-07 | accepted |
| 33 | [Fullpage is inferred from the board's shape, not declared by the caller](.agents/adr/0033-fullpage-is-inferred-from-the-board-s-shape.md) | 2026-08-07 | narrowed by 171 |
| 35 | [An undelivered comment rides the thread's next packet](.agents/adr/0035-undelivered-comment-rides-the-thread-s-next-packet.md) | 2026-08-07 | narrowed by 45 and 46; widened by 107 |
| 36 | [An upgrade widens a carried-forward root record back to the current defaults](.agents/adr/0036-upgrade-widens-a-carried-forward-root-record-back.md) | 2026-08-07 | accepted |
| 38 | [`/file/` is deleted; the board is the only way to see a rendered page](.agents/adr/0038-file-is-deleted-the-board-is-the-only.md) | 2026-08-07 | accepted |
| 40 | [Over an artifact that fills the window the header condenses into a centred pill; every other header is a solid bar that stays](.agents/adr/0040-board-header-condenses-into-a-centred-pill.md) | 2026-08-07 | narrowed by 59, 89; amended by 152; amended 2026-11-25 for phones; narrowed by 173, 174; amended 2026-12-22 |
| 42 | [Rounds are the board's pages, one on screen at a time](.agents/adr/0042-rounds-are-the-board-s-pages-flipped-left.md) | 2026-08-07 | its pager replaced by 173; narrowed by 174; amended 2026-12-22 |
| 44 | ["A page board is never sent" is a browser rule, not a daemon rule](.agents/adr/0044-page-board-is-never-sent-is-a-browser.md) | 2026-08-07 | narrowed by 45 |
| 45 | [A page board may be awaited, and the caller declares it](.agents/adr/0045-page-board-may-be-awaited-and-the-caller.md) | 2026-08-07 | narrows 35 and 44; completed by 50 |
| 46 | [Commenting exists only where someone is waiting](.agents/adr/0046-commenting-exists-only-where-someone-is-waiting.md) | 2026-08-07 | narrows 35; widened by 98, 101 |
| 47 | [The wait is 40 minutes, for every round, and the page shows what is left](.agents/adr/0047-wait-is-40-minutes-for-every-round-and.md) | 2026-08-07 | narrowed by 145, 146, 157 |
| 50 | [A wait that dies is recorded on the round](.agents/adr/0050-wait-that-dies-is-recorded-on-the-round.md) | 2026-08-08 | completes 45 |
| 55 | [A stranded round is announced, not opened onto](.agents/adr/0055-stranded-round-is-announced-not-opened-onto.md) | 2026-08-09 | narrows 4; widened by 58; narrowed by 74; narrowed by 91; widened by 92 |
| 56 | [The launcher may compose a notification body, behind a filter](.agents/adr/0056-launcher-may-compose-a-notification-body-behind-a.md) | 2026-08-09 | narrows 19; widened by 128 |
| 57 | [The banner opens the board it names](.agents/adr/0057-banner-opens-the-board-it-names.md) | 2026-08-09 | narrows 72; narrowed by 75; narrowed by 93 |
| 58 | [One notifier for a round, and it is the daemon's](.agents/adr/0058-one-notifier-for-a-round-and-it-is.md) | 2026-08-09 | widens 55; narrowed by 73 |
| 59 | [The board clears its own chrome band, the artifact does not](.agents/adr/0059-board-clears-its-own-chrome-band-the-artifact.md) | 2026-08-09 | narrows 40; amended 2026-11-25 for phones; narrowed by 173 |
| 62 | [Third-party rendering code is vendored, not depended on](.agents/adr/0062-third-party-rendering-code-is-vendored-not-depended.md) | 2026-08-09 | accepted |
| 63 | [Code renders highlighted, six-hue, with the file's own line numbers](.agents/adr/0063-code-renders-highlighted-six-hue-with-the-file.md) | 2026-08-09 | narrowed by 64 |
| 64 | [A diff row suppresses syntax colour](.agents/adr/0064-diff-row-suppresses-syntax-colour.md) | 2026-08-09 | narrows 63 |
| 65 | [One tokenizer serves both a code block and a markdown fence](.agents/adr/0065-one-tokenizer-serves-both-a-code-block-and.md) | 2026-08-09 | accepted |
| 67 | [The pomodoro day runs 05:00 to 05:00, and its rollover ends the loop](.agents/adr/0067-the-pomodoro-day-runs-05-00-to-05-00-and.md) | 2026-08-10 | narrows 8; narrowed by 68 |
| 68 | [A session that must not start the timer marks itself](.agents/adr/0068-a-session-that-must-not-start-the-timer-marks.md) | 2026-08-10 | narrows 67 |
| 69 | [A conversation boundary is declared by the agent, and starts a new thread](.agents/adr/0069-a-conversation-boundary-is-declared-by-the-agent.md) | 2026-08-10 | narrowed by 114; amended by 150 |
| 70 | [A page references its script and styles, content-addressed and never rewritten](.agents/adr/0070-a-page-references-its-script-and-styles-content-addressed.md) | 2026-08-10 | narrowed by 164 |
| 71 | [The store is prunable by hand, and the promise not to prune it is dropped](.agents/adr/0071-the-store-is-prunable-by-hand-and-the-promise-is-dropped.md) | 2026-08-10 | relates to 70 |
| 72 | [The status item is a second process of the same bundle](.agents/adr/0072-status-item-is-a-second-process-of-the.md) | 2026-08-10 | replaces the deleted 9; narrowed by 57 |
| 73 | [Attended survives a look-away for two minutes](.agents/adr/0073-attended-survives-a-look-away-for-two.md) | 2026-08-10 | narrows 58 |
| 74 | [A round is announced once, and the mark outlives the absence](.agents/adr/0074-round-is-announced-once-and-the-mark.md) | 2026-08-10 | narrows 55; narrowed by 97 |
| 75 | [The bundle is an agent app, not a background-only one](.agents/adr/0075-bundle-is-an-agent-app-not-background.md) | 2026-08-10 | narrows 57; relates to 72 |
| 76 | [A launch that did not come from launchd refuses to supervise](.agents/adr/0076-no-argument-launch-refuses-to-supervise.md) | 2026-08-10 | relates to 75 |
| 77 | [The index polls for its rows](.agents/adr/0077-index-polls-for-its-rows.md) | 2026-08-10 | SSE half amended by 87 |
| 78 | [The `select` message is deleted; a stage may propose, never decide](.agents/adr/0078-select-message-is-deleted-a-stage-may-propose.md) | 2026-08-01 | narrowed by 174 |
| 80 | [The status item carries no colour](.agents/adr/0080-the-status-item-carries-no-colour.md) | 2026-08-10 | relates to 72; narrowed by 83, 84 |
| 81 | [The popover takes focus](.agents/adr/0081-the-popover-takes-focus.md) | 2026-08-10 | relates to 72; relates to 75 |
| 82 | [Forward and Restart preserve paused](.agents/adr/0082-forward-and-restart-preserve-paused.md) | 2026-08-10 | relates to 81 |
| 83 | [Paused says so with shape, not a number](.agents/adr/0083-paused-says-so-with-shape-not-a-number.md) | 2026-08-10 | narrows 80; narrowed by 88 |
| 84 | [One signal, one dimension, in the status glyph](.agents/adr/0084-one-signal-one-dimension-in-the-status-glyph.md) | 2026-08-10 | narrows 80; relates to 83; narrowed by 94; narrowed by 103 |
| 85 | [The tab carries one mark](.agents/adr/0085-the-tab-carries-one-mark.md) | 2026-08-10 | relates to 84 |
| 86 | [The status item learns by push and survives by poll](.agents/adr/0086-the-status-item-learns-by-push-and-survives-by-poll.md) | 2026-08-10 | replaces 79; relates to 77; relates to 72 |
| 87 | [The index page holds the stream, not only the poll](.agents/adr/0087-the-index-page-holds-the-stream-not-only-the-poll.md) | 2026-08-10 | amends 77; relates to 86 |
| 88 | [The popover's timer line mirrors the index page](.agents/adr/0088-the-popover-timer-line-mirrors-the-index-page.md) | 2026-08-11 | narrows 83; relates to 81; completed by 90 |
| 89 | [The pill names a Submitted round](.agents/adr/0089-the-pill-names-a-submitted-round.md) | 2026-08-11 | narrows 40; relates to 50; narrowed by 156 |
| 90 | [An absent Timer names the state and nothing else](.agents/adr/0090-an-absent-timer-names-the-state-and-nothing-else.md) | 2026-08-11 | completes 88; relates to 83 |
| 91 | [A fresh board defers to an open tab](.agents/adr/0091-a-fresh-board-defers-to-an-open-tab.md) | 2026-08-11 | narrows 55; widened by 92 |
| 92 | [The Banner covers a Suppressed content-only board](.agents/adr/0092-the-banner-covers-a-suppressed-content-only-board.md) | 2026-08-11 | widens 55; widens 91; narrowed by 106 |
| 93 | [A click surfaces the existing tab](.agents/adr/0093-a-click-surfaces-the-existing-tab.md) | 2026-08-11 | narrows 57; relates to 72 |
| 94 | [The ring is work's alone](.agents/adr/0094-the-ring-is-works-alone.md) | 2026-08-11 | narrows 84; relates to 83 |
| 95 | [Mermaid is vendored, closing the CSP's last external-host allowance](.agents/adr/0095-mermaid-is-vendored-closing-the-csp-s-last.md) | 2026-08-11 | widens 62; relates to 70; widened by 108 |
| 97 | [An amend to the marked round moves it back one, unless the reviewer is Attended](.agents/adr/0097-an-amend-to-the-marked-round-moves-it-back-one.md) | 2026-08-11 | narrows 74 |
| 98 | [The comment toggle follows commentability](.agents/adr/0098-comment-toggle-follows-commentability.md) | 2026-08-11 | widens 46; widened by 101; narrowed by 186 |
| 99 | [The packet says `lost`, not `resolved`](.agents/adr/0099-packet-says-lost-not-resolved.md) | 2026-08-11 | relates to 28 |
| 100 | [A re-install prints twelve lines, and the standing prose is first-run-only](.agents/adr/0100-a-re-install-prints-twelve-lines.md) | 2026-08-11 | relates to 36 |
| 101 | [A sent round is uncommentable](.agents/adr/0101-a-sent-round-is-uncommentable.md) | 2026-08-11 | widens 46, 98 |
| 102 | [One copy of the mechanism, not one caller-facing file](.agents/adr/0102-one-copy-of-the-mechanism-not-one-caller-facing-file.md) | 2026-08-12 | narrows 5, 11; amended by 166 |
| 103 | [The pomodoro is optional, and off is absence](.agents/adr/0103-the-pomodoro-is-optional-and-off-is-absence.md) | 2026-08-12 | narrows 84; narrowed by 105; relates to 8, 67, 68, 72, 90 |
| 104 | [A shape change reloads the page; values patch in place](.agents/adr/0104-a-shape-change-reloads-values-patch-in-place.md) | 2026-08-12 | relates to 103 |
| 105 | [The pomodoro ships off](.agents/adr/0105-the-pomodoro-ships-off.md) | 2026-08-12 | narrows 103; relates to 68, 84, 90 |
| 106 | [Off silences even a Suppressed board's Banner](.agents/adr/0106-off-silences-even-a-suppressed-boards-banner.md) | 2026-08-14 | narrows 92 |
| 107 | [Answers a packet never carried ride the next packet](.agents/adr/0107-answers-a-packet-never-carried-ride-the-next-packet.md) | 2026-08-17 | widens 35; relates to 50, 115; widened by 146 |
| 108 | [The board lends its engine to a marked stage](.agents/adr/0108-the-board-lends-its-engine-to-a-marked-stage.md) | 2026-08-19 | widens 95; relates to 70; narrowed by 171 |
| 109 | [The positions payload is answered in frame viewport coordinates](.agents/adr/0109-positions-are-answered-in-frame-viewport-coordinates.md) | 2026-08-20 | relates to 99 |
| 110 | [A question's context is one panel, and long prose folds](.agents/adr/0110-a-questions-context-is-one-panel-and-long-prose-folds.md) | 2026-09-03 | widens 26; relates to 28, 111; widened by 119; amended by 133; narrowed by 174; narrowed by 185 |
| 111 | [A question carries an explainer of its own](.agents/adr/0111-a-question-carries-an-explainer-of-its-own.md) | 2026-09-03 | relates to 26, 110 |
| 112 | [A post with a failed reference is refused](.agents/adr/0112-a-post-with-a-failed-reference-is-refused.md) | 2026-09-03 | relates to 3; widened by 117 |
| 113 | [A stage link is handled by the board, and an outbound address opens at once](.agents/adr/0113-a-stage-link-is-handled-by-the-board.md) | 2026-09-10 | relates to 95, 59, 172; amended 2026-12-22 |
| 114 | [An Abandoned round accepts a late Send](.agents/adr/0114-an-abandoned-round-accepts-a-late-send.md) | 2026-09-10 | narrows 69; relates to 50, 107; widened by 175 |
| 115 | [`read` is a pure read of a board](.agents/adr/0115-read-is-a-pure-read-of-a-board.md) | 2026-09-10 | relates to 35, 107, 114 |
| 116 | [One daemon, three clients: the registration declares the human](.agents/adr/0116-one-daemon-three-clients-the-registration-declares-the-human.md) | 2026-09-10 | relates to 5, 68, 100; widened by 127 |
| 117 | [A post with a diagram that does not parse is refused](.agents/adr/0117-a-post-with-a-diagram-that-does-not-parse-is-refused.md) | 2026-09-18 | widens 112; relates to 62 |
| 118 | [Remote review rides an SSH tunnel; the daemon stays loopback-only](.agents/adr/0118-remote-review-rides-an-ssh-tunnel.md) | 2026-09-28 | relates to 116; narrowed by 158, 159 |
| 119 | [A stage fits its content and folds past 600px](.agents/adr/0119-a-stage-fits-its-content-and-folds-past-600px.md) | 2026-10-12 | widens 110; narrowed by 171, 174 |
| 120 | [One Pull-out in the corner of every rendered block](.agents/adr/0120-one-pull-out-in-the-corner-of-every-rendered-block.md) | 2026-10-12 | relates to 22, 110; narrowed by 171, 174, 181 |
| 121 | [An html stage may carry the post limit](.agents/adr/0121-an-html-stage-may-carry-the-post-limit.md) | 2026-10-19 | amends 7; relates to 112, 117; amended by 122; narrowed by 138 |
| 122 | [A page carries each stage once](.agents/adr/0122-a-page-carries-each-stage-once.md) | 2026-10-19 | amends 121; relates to 32, 42, 181; narrowed by 138; amended by 164 |
| 123 | [The board keeps missions beside its rounds](.agents/adr/0123-the-board-keeps-missions-beside-its-rounds.md) | 2026-10-28 | relates to 5, 71, 115; amended by 130, 140, 141, 169; narrowed by 134; amended by 178 |
| 125 | [A card's Fire and Merge answer a live round; Stop is an order](.agents/adr/0125-a-cards-fire-and-merge-answer-a-live-round.md) | 2026-10-28 | relates to 46, 114, 123, 126; narrowed by 134, 183; amended by 161; its card ended by 176; its Stop and comment moved by 177; its `by` narrowed by 181 |
| 126 | [A relay answers a round on the person's words, marked relayed](.agents/adr/0126-a-relay-answers-a-round-on-the-persons-words.md) | 2026-10-28 | relates to 114, 115, 125 |
| 127 | [A background session passes the guard and opens no tab](.agents/adr/0127-a-background-session-passes-the-guard-and-opens-no-tab.md) | 2026-10-28 | widens 116 |
| 128 | [Mission changes speak once a minute, from a read-only watch](.agents/adr/0128-mission-changes-speak-once-a-minute-from-a-read-only-watch.md) | 2026-10-28 | widens 56; relates to 71, 72, 94, 106; amended by 130; amended 2026-12-22 |
| 129 | [A mission's session is live while bound and not gone](.agents/adr/0129-a-missions-session-is-live-while-bound-and-not-gone.md) | 2026-10-28 | relates to 123, 125; amended by 140, 141, 148, 149 |
| 130 | [A mission's last state is released, and landed records migrate](.agents/adr/0130-a-missions-last-state-is-released.md) | 2026-10-28 | amends 123, 128; relates to 129, 176 |
| 131 | [Sessions reach the board over a route, held in memory](.agents/adr/0131-sessions-reach-the-board-over-a-route-held-in-memory.md) | 2026-10-29 | relates to 5, 123, 125, 128, 129; amended by 141, 147, 150, 161, 165; narrowed by 176, a tab's orders ended and only an owed round holding it; amended by 182 |
| 132 | [Any block may carry card fields](.agents/adr/0132-any-block-may-carry-card-fields.md) | 2026-10-29 | relates to 133 |
| 133 | [Every block is a titled card, with no type caption](.agents/adr/0133-every-block-is-a-titled-card-with-no-type-caption.md) | 2026-10-29 | amends 110; relates to 28, 132; narrowed by 171; narrowed by 185 |
| 134 | [Send covers the page on screen, and needs you reads a board's newest asking round](.agents/adr/0134-send-covers-the-page-on-screen.md) | 2026-10-29 | narrows 123, 125; relates to 42, 114; amended by 150, 155, 168, 175 |
| 138 | [Round pages are one centred 1100px column, in Linear's card density](.agents/adr/0138-round-pages-one-centred-1100px-column-in-linear-card-density.md) | 2026-10-29 | replaces 136; narrows 121, 122; relates to 26, 110, 120, 133, 176; narrowed by 171, 174; narrowed by 185 |
| 139 | [Inter is bundled, and "no web fonts and no external assets" narrows to "no external assets"](.agents/adr/0139-inter-is-bundled-no-external-assets-only.md) | 2026-10-29 | relates to 62, 70, 95, 138, 171 |
| 140 | [A mission card reads from facts: an open round ahead of stalled, PR states from GitHub, a gone session said](.agents/adr/0140-a-mission-card-reads-from-facts.md) | 2026-10-30 | amends 123, 129; relates to 125, 128, 134; amended by 147; its card ended by 176; narrowed by 177 |
| 141 | [A session joins its mission by its own id, one at a time, and takes the PM's orders](.agents/adr/0141-a-session-joins-its-mission-by-its-own-id.md) | 2026-10-30 | amends 123, 129, 131; relates to 125, 126; amended by 150 |
| 143 | [A reinstall fails on a refused read under ~/Documents, after registering](.agents/adr/0143-a-reinstall-fails-on-a-refused-read-under-documents.md) | 2026-10-30 | relates to 15, 100 |
| 144 | [A browser shares one stream, and its tabs are Watchers by beats](.agents/adr/0144-a-browser-shares-one-stream-and-beats-for-its-tabs.md) | 2026-11-02 | relates to 55, 58, 73, 87; amended 2026-12-22 |
| 145 | [The reviewer's activity restarts the wait, for a shim that follows the stored deadline](.agents/adr/0145-the-reviewers-activity-restarts-the-wait.md) | 2026-11-04 | narrows 47; relates to 50, 57, 74, 144 |
| 146 | [A Claude Code session whose wait ended keeps an answer watch on the round, and the watch spends it](.agents/adr/0146-a-timed-out-round-keeps-an-answer-watch-that-spends-it.md) | 2026-11-04 | narrows 47; widens 107; relates to 115, 145 |
| 147 | [A retired mission asks nothing and leaves the lists once its work is done; a blocked job its mission moved on from is no card](.agents/adr/0147-a-retired-mission-asks-nothing-and-a-left-behind-job-is-no-card.md) | 2026-11-04 | amends 131, 140; relates to 123, 128, 141; amended by 161, 165; amended 2026-12-22, amending 161 |
| 148 | [At most eight sessions work at once, twelve alive](.agents/adr/0148-at-most-eight-sessions-work-at-once.md) | 2026-11-06 | amends 129; amended by 149 |
| 149 | [Ten background sessions work at once, fourteen alive; the PM's tab holds no slot](.agents/adr/0149-ten-background-sessions-work-the-pms-tab-holds-no-slot.md) | 2026-11-09 | amends 129, 148; amended by 165 |
| 150 | [One board per mission, each round its session's](.agents/adr/0150-one-board-per-mission-each-round-its-sessions.md) | 2026-11-11 | amends 69, 131, 134, 141; amended by 151, 165, 169 |
| 151 | [A hand-over reopens the last session's unanswered rounds in place](.agents/adr/0151-a-hand-over-reopens-the-last-sessions-unanswered-rounds-in-place.md) | 2026-11-15 | amends 150; relates to 69, 114, 145, 146; amended by 153, 155 |
| 152 | [The top strip takes clicks on its controls only, holds Download round on a full-page round, and leaves for a mock's full-size view](.agents/adr/0152-the-top-strip-takes-clicks-on-its-controls-only-and-leaves-for-a-mocks-full-size-view.md) | 2026-11-15 | amends 40; relates to 33, 59, 120; amended 2026-11-25 for phones, 2026-12-22; amended by 179 |
| 153 | [A session that left its mission hands its unanswered rounds to the next join](.agents/adr/0153-a-session-that-left-its-mission-hands-its-unanswered-rounds-to-the-next-join.md) | 2026-11-16 | amends 151; relates to 150 |
| 154 | [A saved mock is the page's own file and runs its scripts; a round's file stays script-free](.agents/adr/0154-a-saved-mock-is-the-pages-own-file-and-runs-its-scripts.md) | 2026-11-16 | relates to 22, 32, 78, 95, 108, 120, 122, 152; amended by 180 |
| 155 | [A reopened round holds its mission's card at needs you behind a later round](.agents/adr/0155-a-reopened-round-holds-its-missions-card-at-needs-you-behind-a-later-round.md) | 2026-11-16 | amends 134, 151; relates to 150; its card ended by 176, its rule kept |
| 156 | [The pill reads `open` on an unsent round whose Send works](.agents/adr/0156-the-pill-reads-open-on-an-unsent-round-whose-send-works.md) | 2026-11-16 | narrows 89; relates to 44, 114 |
| 157 | [The wait is 50 minutes, ten inside a session's prompt cache](.agents/adr/0157-the-wait-is-50-minutes-ten-inside-a-sessions-prompt-cache.md) | 2026-11-24 | narrows 47; relates to 145, 151 |
| 158 | [Away: the owner's devices reach the board through Tailscale's forwarder, each browser signed in by a link](.agents/adr/0158-away-the-owners-devices-reach-the-board-through-tailscales-forwarder.md) | 2026-11-24 | narrows 118; relates to 55, 125, 159, 183 |
| 159 | [A sign-in lasts while it is used: 400 days, renewed, and a tapped link opens a board on a cookie of its own](.agents/adr/0159-a-sign-in-lasts-while-it-is-used.md) | 2026-11-24 | narrows 118; replaces the 2026-07-31 cut to 30 days (no entry); relates to 158 |
| 161 | [Parked has its own column, an ended tab reads ended and leaves after 24 hours, and a Fire with a note waits for its session](.agents/adr/0161-parked-has-its-own-column-an-ended-tab-leaves-and-a-fire-with-a-note-waits.md) | 2026-12-01 | amends 125, 131, 147; relates to 128, 129, 140; amended by 167; its columns ended by 176; its day for an ended job widened to every blocked job with no process by 147 |
| 162 | [A landing's changed screens are one strip block: the afters in a row, each before a click away](.agents/adr/0162-a-landings-changed-screens-are-one-strip-block.md) | 2026-12-01 | relates to 121, 122, 132, 133; amended by 163 |
| 163 | [A strip is a viewer: one screen at a time at full width, with a jump row of the poster's thumbnails](.agents/adr/0163-a-strip-is-a-viewer-one-screen-at-a-time-with-a-jump-row.md) | 2026-12-03 | amends 162; relates to 121, 122; amended 2026-12-22 |
| 164 | [The served page holds the rounds off screen; the archived file stays a full render](.agents/adr/0164-the-served-page-holds-the-rounds-off-screen-the-archive-stays-whole.md) | 2026-12-07 | amends 122; narrows 1, 70; relates to 42, 181; amended by 173 |
| 165 | [A work's landing steps are stored on its record, each step's reading derived on every read](.agents/adr/0165-a-works-landing-steps-are-stored-on-its-record.md) | 2026-12-14 | amends 131, 147, 149, 150; relates to 123, 130, 140, 161; amended by 168; narrowed by 173, 177 |
| 166 | [The track is a skill of its own with a command: one description line, no tool](.agents/adr/0166-the-track-is-a-skill-of-its-own-with-a-command.md) | 2026-12-14 | amends 102; relates to 5, 11, 165 |
| 167 | [A card is stops and one line, in one stop vocabulary across the card, a round's page, the track page and Flow](.agents/adr/0167-a-card-is-stops-and-one-line.md) | 2026-12-14 | amends 161; relates to 125, 165, 176; amended by 168; its card ended by 176, its bar on a round by 173, its track page by 177 |
| 168 | [A step is on the person only while there is something to open, a round owed or a link its session gave, and a click opens it](.agents/adr/0168-a-step-is-on-the-person-only-while-there-is-something-to-open.md) | 2026-12-15 | amends 134, 165, 167; relates to 128, 147, 149, 155, 164; narrowed by 176, 177; amended by 182 |
| 169 | [A post names only a stored mission, and only its own session's; naming its own counts as that session's post](.agents/adr/0169-a-post-names-only-a-stored-mission-and-only-its-sessions-own.md) | 2026-12-17 | amends 123, 150; relates to 141 |
| 170 | [A post names its round a go page or a landing, by a field on a block, and an older round is read by what it asks or how its title ends](.agents/adr/0170-a-post-names-its-round-a-go-page-or-a-landing.md) | 2026-12-22 | relates to 125, 134, 150, 171, 173 |
| 171 | [One kit in the board draws a named round, on the board's own ground with no card, frame or fold](.agents/adr/0171-one-kit-in-the-board-draws-a-named-round.md) | 2026-12-22 | narrows 33, 108, 119, 120, 133, 138; relates to 62, 95, 139, 170, 172; narrowed by 184 |
| 172 | [Out of a frame come positions and navigation keys only; names come from the stored page](.agents/adr/0172-out-of-a-frame-come-positions-and-navigation-keys-only.md) | 2026-12-22 | relates to 32, 78, 109, 113, 152, 171, 173; amended by 186 |
| 173 | [An outline beside the page replaces the pager, over every board of the mission](.agents/adr/0173-an-outline-beside-the-page-replaces-the-pager.md) | 2026-12-22 | replaces the pager of 42, and 66; narrows 40, 59, 165, 167; amends 164; relates to 30, 134, 150, 170, 172, 177; narrowed by 189 |
| 174 | [A round that asks shows one question at a time, its pictures beside it](.agents/adr/0174-a-round-that-asks-shows-one-question-at-a-time.md) | 2026-12-22 | narrows 22, 26, 40, 42, 78, 110, 119, 120, 138; relates to 111, 134, 170, 173; narrowed by 185 |
| 175 | [What is typed stays in the browser until it is sent, and Send goes back to where the round was opened from](.agents/adr/0175-what-is-typed-stays-in-the-browser-and-send-goes-back.md) | 2026-12-22 | replaces 160; amends 134; widens 114; relates to 44, 55, 91, 93, 107, 173, 176 |
| 176 | [Flow is the home page and opens on what only the PM can move; the Missions page goes](.agents/adr/0176-flow-is-home-and-opens-on-what-only-the-pm-can-move.md) | 2026-12-22 | replaces 124 and the cards of 137; narrows 125, 131, 140, 155, 161, 167, 168; relates to 30, 40, 46, 87, 98, 123, 128, 134, 175, 177, 178; narrowed by 183 |
| 177 | [A mission opens on the owed round that has waited longest, else on its front page; the track page goes](.agents/adr/0177-a-mission-opens-on-what-waits-else-on-its-front-page.md) | 2026-12-22 | narrows 125, 140, 165, 167, 168; relates to 129, 155, 170, 173, 176, 183 |
| 178 | [Boards lists every mission, finished ones too, and its search finds a page by its name](.agents/adr/0178-boards-lists-every-mission-and-finds-a-page-by-name.md) | 2026-12-22 | replaces the list of 137; amends 123; relates to 77, 87, 115, 130, 147, 170, 176 |
| 179 | [Show puts one part of a go page or a landing on the whole screen, without what is between the PM and the agent](.agents/adr/0179-show-puts-one-part-of-a-page-on-the-whole-screen.md) | 2026-12-22 | amends 152; relates to 40, 170, 171, 172, 173 |
| 180 | [A saved go page or landing is its page, drawn into the file; a saved board opens under its own outline](.agents/adr/0180-a-saved-named-round-is-its-page-and-a-saved-board-its-outline.md) | 2026-12-22 | amends 154; relates to 108, 139, 152, 164, 171, 173 |
| 181 | [Full size shows a question's pictures, or a strip's screens, together and where they stand in the page](.agents/adr/0181-full-size-shows-the-pictures-where-they-stand.md) | 2026-12-22 | narrows 22, 120, 125; relates to 78, 122, 163, 164, 172, 174, 179; amended by 186 |
| 182 | [A session whose own agents or commands still run reads as worked on, never idle](.agents/adr/0182-a-session-whose-agents-still-run-reads-as-worked-on.md) | 2026-12-22 | amends 131, 168; relates to 129, 140, 149, 165, 176 |
| 183 | [A mission is opened at the top of the page that waits, never at its question](.agents/adr/0183-a-mission-is-opened-at-the-top-of-the-page-that-waits.md) | 2026-12-23 | replaces 142; narrows 125, 176; relates to 134, 175, 177 |
| 184 | [A landing opens on what needs an answer, and the rest stands in closed rows](.agents/adr/0184-a-landing-opens-on-what-needs-an-answer.md) | 2026-12-23 | narrows 171; relates to 122, 170, 173, 179, 180 |
| 185 | [The part read before the questions is drawn as a page from its own blocks, and the last question ends on Send](.agents/adr/0185-the-part-read-first-is-a-page-and-the-last-question-ends-on-send.md) | 2026-12-23 | narrows 110, 133, 138, 174; relates to 111, 119, 154, 171, 173 |
| 186 | [One Comment button above each mock, and a box beside the part that was clicked](.agents/adr/0186-one-comment-button-above-each-mock-and-a-box-beside-the-part.md) | 2026-12-24 | narrows 98; replaces 96; amends 172, 181; relates to 28, 171, 174, 175 |
| 187 | [A typed address opens a list or a front page on the tap cookie, and the page holds its presses for a second](.agents/adr/0187-a-typed-address-opens-a-list-on-the-tap-cookie-and-holds-its-presses.md) | 2026-12-29 | narrows 159; relates to 158, 177 |
| 188 | [A certificate of the user's own keeps the grant across updates, and a failure to sign with it stops the install](.agents/adr/0188-a-certificate-of-the-users-own-keeps-the-grant-across-updates.md) | 2026-12-29 | relates to 13, 15, 143 |
| 189 | [A list of every round opens from a button in the header, and a yellow button leads back to the round that waits](.agents/adr/0189-a-list-of-every-round-opens-from-the-header-and-a-yellow-button-leads-back.md) | 2026-12-30 | narrows 173; relates to 42, 114, 172, 174, 187 |
| 190 | [An arrow on Flow takes the side of a stop that faces the other, one straight line where nothing stands between](.agents/adr/0190-an-arrow-on-flow-takes-the-side-that-faces-the-other-stop.md) | 2026-12-30 | relates to 165, 167, 176 |
