---
schema: 1
id: keeper.workspace
kind: behavior
status: draft
title: Workspace for seeing and reviewing
links:
  - {rel: depends_on, target: keeper.review}
  - {rel: depends_on, target: keeper.apply}
  - {rel: depends_on, target: keeper.privacy}
---

## Intent
A developer can see what the tool is doing, what it changed and what is waiting for a decision, and can review as little or as much of the spec as they choose, without reading files or terminal output.

## Requirements

- [UI-01] `speckeeper serve` opens a local browser workspace over the same files the CLI uses, with no database. Every action in the workspace is also a CLI command and goes through the same validation and safe write. Refresh the view when files change on disk.
- [UI-02] Provide an inbox of items awaiting a decision: disputes, known regressions, rules worth confirming and hand-edited rules. In full review mode also list every observed rule. Show counts and filter by document, label and run.
- [UI-03] Show each item with its rule text, label, examples, the cited source lines read from the cited commit, covering tests and the run that produced it. Show a rewrite as before and after text. Show a dispute with its hunk and proposed replacement.
- [UI-04] Offer confirm, edit then confirm, reject and the three dispute resolutions on each item. Offer bulk confirm for a selection or a whole document. Provide keyboard shortcuts for next, confirm and reject.
- [UI-05] Provide an activity view of every run with command, trigger (manual or automatic), start time, duration, commit range, model, token count and cost, files written, rules added, rewritten and retired, disputes raised, evidence rejected and errors. Distinguish unknown cost from zero. Open a run to see the exact diff it wrote.
- [UI-06] Show a running job live with its current step and progress, and allow cancel. A cancelled run writes nothing further and is recorded as cancelled.
- [UI-07] Provide a reader that browses the spec by document with labels visibly distinct, searches rule text and IDs, and opens any rule to its evidence and the runs that touched it. Show per-document and project totals of confirmed, observed and disputed rules and list uncovered paths.
- [UI-08] Let the developer start document and sync from the workspace, with the same outbound preview and cost estimate as the CLI before anything is sent.
- [UI-09] Offer opt-in automatic sync while the workspace is running. Poll HEAD, run sync when it moves and record the run as automatic. Respect a daily spend limit and a pause control. Never commit.

## Examples

- [UI-01] Confirming LASER-01 in the browser produces fixtures/document/expected-confirmed.md byte for byte, the same as the CLI. Editing weapons.md in an editor updates the open page.
- [UI-02] After the fixture document run, the inbox shows LASER-01 under worth confirming. Switching the project to full review mode lists all three observed rules.
- [UI-03] Opening LASER-01 shows lines 14 to 17 of src/combat/weapons.ts with the quoted line highlighted and the test name beside it.
- [UI-04] Selecting the three weapon rules and pressing bulk confirm removes three markers in one write. Rejecting AUTOCANNON-01 removes it and a rerun of document does not bring it back.
- [UI-05] The activity view lists the document run with three rules added and one evidence rejection for the fabricated response. A replayed run shows cost as unknown, not zero.
- [UI-06] Cancelling a document run across four documents after the second leaves two documents written and the run marked cancelled.
- [UI-07] The reader shows combat.weapons with one confirmed and two observed rules. Searching LASER-01 opens the rule and lists the run that added it.
- [UI-08] Starting document from the workspace shows two files and an estimated cost and sends nothing until approved.
- [UI-09] With automatic sync on, committing the fixture patch produces an automatic run and one dispute in the inbox within a polling interval. With the daily limit reached, the run is recorded as paused with the reason.

## Rationale
Trust comes from seeing the work. A developer who can watch a run, open the lines behind a rule and approve with one key will review more than one who has to read diffs in a terminal. The workspace reads the same files as the CLI so that neither can drift from the other.
