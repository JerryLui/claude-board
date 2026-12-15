---
name: track
description: A work's landing steps as a track on the board. Load at a grill's close when the spec's Runbook has two or more landing steps, and when a landing step moves.
---

<!-- Copied by install.sh from the clone's skills/track/SKILL.md, with the command's path written in; edit it there, since a reinstall overwrites this copy. -->

# track

A track is a work's landing steps in order, kept on the board. `<key>` is the work's key, its spec's descriptor (`BOARD_TRACK`).

**Set the track at a grill's close** when the spec's Runbook has two or more landing steps: one step for each, in the Runbook's order, given whole as a JSON list on stdin or in a file. Setting it again keeps the state of every step id it repeats.

```sh
@TRACK@ set <key> - <<'EOF'
[{ "id": "merge", "label": "Merge the fix", "kind": "merge", "holder": "you", "pr": "https://github.com/acme/api/pull/26" },
 { "id": "apply", "label": "Apply the infra change", "kind": "apply", "holder": "agent", "waitsOn": "step:merge" },
 { "id": "deploy", "label": "Deploy the service", "kind": "deploy", "holder": "other", "waitsOn": "step:ROLES/deploy" },
 { "id": "check", "label": "Check the error rate", "kind": "check", "holder": "clock", "waitsOn": "date:2026-12-20" }]
EOF
```

- At most 20 steps. `id`: 1 to 40 letters, digits, `_` or `-`, unique. `label`: plain words, at most 60 characters.
- `kind`: `merge`, `apply`, `deploy`, `script`, `click` or `check`.
- `holder`, who moves it: `you` (the person), `agent`, `clock` or `other` (another work).
- `state`: `done`, `now` (an agent is on it), `waiting` or `to-come`, the last when left out.
- `pr`, `reason` and `waitsOn`: optional, at most 120 characters each. A merge step's `pr` is its pull request's URL.
- `waitsOn`: `step:<id>` for a step of this work, `step:<key>/<id>` for another work's, `date:YYYY-MM-DD`, or free text.
- `open`: optional, on a `you` step stored `waiting`: the https link where the person does it, at most 500 characters.

**Move a step when it moves**, without sending the list again; `waiting` takes its reason:

```sh
@TRACK@ step <key> <step id> done|now|waiting [--open <url>] [reason...]
```

**Give a link when a click outside the board is all the person has left to do** on their step (a PR to approve, a deploy to start): mark it `waiting --open <url>`, so the board turns it yellow and opens that page. Never give a link carrying a token or signature. A move without `--open` drops the link.

A merge step naming a PR ticks itself once its PR merges: it takes no write, and a `step` on it is refused.

Exit 0 prints the step count and the current step. Exit 2 is a refusal: the fault, naming the step and the field, is on stderr and nothing is stored; fix it and run the command again. Exit 3: the board is down.

Read the whole list, only when you need it, with `@TRACK@ show <key>`.
