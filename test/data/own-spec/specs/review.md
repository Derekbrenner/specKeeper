---
schema: 1
id: keeper.review
kind: behavior
status: draft
title: Attention and status
paths:
  - src/review/**
  - src/runs/**
  - src/cli/**
links:
  - {rel: depends_on, target: keeper.format}
  - {rel: depends_on, target: keeper.git}
---

## Intent
The developer sees everything that needs a decision on one screen and reviews everything else as an ordinary diff.

## Requirements

- [REV-01] `speckeeper status` shows disputes first, then known regressions, then rules worth confirming, then counts by label per document, hand-edited rules, uncovered paths and the last synced commit. It calls no model.
- [REV-02] Show each dispute with the rule, before and after behavior, commit, path, hunk, proposed replacement and the three resolve commands.
- [REV-03] Never prompt about observed rules. Their additions, rewrites and retirements appear only in the run summary and the working-tree diff.
- [REV-04] End every writing command with a summary of files written, rules added, rewritten and retired, disputes raised and evidence rejected. `--dry-run` prints the diff and writes nothing.
- [REV-05] Keep intent, behavior and verification separate wherever rules are shown. A confirmed rule is intent. An observed rule is behavior at a named commit. A test name is a pointer and never a claim that the test passes.
- [REV-07] Write a record of every run to `.speckeeper/local/runs/` with its command, trigger, times, commit range, model, tokens, cost, summary, diff and outcome. `speckeeper runs` lists them. The workspace activity view reads the same records.
- [REV-08] Read the review mode, exceptions or all, from project.toml. In all mode, status counts every observed rule as awaiting review and `--strict` fails while any remain.
- [REV-09] Offer `--json` on every command except `mcp`, whose standard output carries only its protocol. Exit nonzero for validation errors and failed runs. Disputes exit zero unless `--strict` is given.

## Examples

- [REV-01] After the fixture drift, status lists one dispute on LASER-01 above two observed rules and reports zero provider requests.
- [REV-02] The LASER-01 dispute shows firing-tick damage before, next-tick damage after, the hunk in src/combat/weapons.ts and the proposed LASER-02 text.
- [REV-03] With every rule observed, the same drift produces no dispute and no prompt. `git diff` shows one rewritten rule and one rewritten example.
- [REV-04] `speckeeper sync --dry-run` prints the same diff and leaves the working tree and checkpoint unchanged.
- [REV-05] `speckeeper context` prints LASER-01 as confirmed intent and AUTOCANNON-01 as observed at its commit. Neither line says a test passed.
- [REV-07] After the fixture document run, `speckeeper runs` shows one run with three rules added and its diff. Purge removes the record and leaves the spec intact.
- [REV-08] With review mode all, status reports three rules awaiting review. After confirming all three, `status --strict` exits zero.
- [REV-09] A CI step runs `speckeeper check --json` and fails on an orphan example. `speckeeper status --strict` fails while LASER-01 is disputed. `speckeeper mcp --json` is a usage error.

## Rationale
An inbox that grows with every commit gets ignored. Limiting attention to contradictions keeps the list short enough to clear, and Git already provides a good review surface for the rest.

## History
- [REV-06] {superseded REV-09} Offer `--json` on every command. Exit nonzero for validation errors and failed runs. Disputes exit zero unless `--strict` is given.
- [REV-06] A CI step runs `speckeeper check --json` and fails on an orphan example. `speckeeper status --strict` fails while LASER-01 is disputed.
