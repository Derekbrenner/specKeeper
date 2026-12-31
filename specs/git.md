---
schema: 1
id: keeper.git
kind: behavior
status: draft
title: Keeping specs current from commits
paths:
  - src/git/**
  - src/pipeline/sync.ts
  - src/pipeline/outcomes.ts
  - src/pipeline/hunks.ts
  - src/review/resolve.ts
  - src/review/sync-state.ts
links:
  - {rel: depends_on, target: keeper.document}
  - {rel: depends_on, target: keeper.privacy}
rule_tags:
  ONT-01: { feature: ontology }
---

## Intent
Specs follow the code as it lands. The developer hears about a change only when it contradicts something a human decided.

## Requirements

- [GIT-01] `speckeeper sync` analyzes the checked-out branch from its last synced commit to HEAD, reading committed trees only. The first run records HEAD as the baseline and analyzes nothing. Offer `--from <commit>` for backfill. Sync itself never fetches, switches branches, installs hooks or commits; only upkeep, once a person has turned it on, fetches and commits around it (keeper.upkeep).
- [GIT-02] Decide findings from the net diff across the range. Use individual commits for attribution and message hints only. A merge, squash, rebase or fast-forward that produces the same trees gives the same findings.
- [GIT-03] Select candidate rules from documents whose `paths` match changed files and from rule addresses named in commit messages or code comments. Report changed paths that no document covers and offer to document them. Skip spec-only changes and excluded paths.
- [GIT-04] Ask the model to report, per candidate rule, behavior unchanged, changed or removed, and any new behavior, each with evidence verified as in keeper.document#NEW-04. The model never chooses a label or edits a confirmed rule.
- [GIT-05] Apply outcomes deterministically. Rewrite a changed observed rule and its example in place under the same ID. Retire a removed observed rule to History. Add new behavior as an observed rule. Mark a changed or removed confirmed rule `{disputed}`, leave its text untouched and record the commit, path, hunk, before and after behavior and proposed replacement.
- [GIT-06] `speckeeper resolve <address>` settles a dispute one of three ways. `--regression` keeps the rule, lists it as a known regression and clears the marker when a later sync finds the behavior restored. `--intended` supersedes the rule with the proposed or edited text as a new confirmed rule. `--dismiss <reason>` removes the marker and suppresses the same finding for the same change.
- [GIT-07] Keep the last synced commit per branch in `.speckeeper/local/`. Advance it only after all writes succeed. When the checkpoint is not an ancestor of HEAD, report a gap and require `--from` or `--baseline`.
- [GIT-08] Report binary files, over-budget ranges and provider failures as not analyzed, never as clean. Show estimated cost before a large range and wait for confirmation or `--yes`.
- [GIT-09] A commit, a commit message or a changed test alone never changes a confirmed rule.
- [ONT-01] `speckeeper sync` includes among its candidates the invariant and transition rules referenced by concepts or actors that changed files or candidate rules touch, and updates the `domain` document's `Model` YAML automatically when code types, state axes or transitions change, with no human-approval gate.

## Examples

- [GIT-01] On first run in the fixture repository, sync records HEAD and writes nothing. While the working tree has uncommitted code, sync ignores it.
- [GIT-02] A branch delays laser damage and then restores it before merging. Sync after the merge reports no laser finding. A squash with the same final tree gives the same result.
- [GIT-03] A commit touching src/render/beam.ts, covered by no document, appears under uncovered paths with the command to document it.
- [GIT-04] Replaying fixtures/drift/response.json after applying change.patch yields one changed finding for LASER-01 with verified evidence on lines 14 to 17.
- [GIT-05] With LASER-01 observed, sync gives fixtures/drift/expected-observed.md and raises no dispute. With LASER-01 confirmed, sync gives fixtures/drift/expected-disputed.md and leaves the rule text unchanged.
- [GIT-06] `resolve combat.weapons#LASER-01 --intended` gives fixtures/drift/expected-intended.md. Choosing `--regression` leaves the file as it was and status shows one known regression.
- [GIT-07] After a force-push replaces the synced commit, sync reports a gap instead of a clean result.
- [GIT-08] With the provider unreachable, sync exits with the range marked not analyzed and the checkpoint unchanged.
- [GIT-09] The fixture patch edits the laser test to expect the delay. LASER-01 stays confirmed and disputed until a human resolves it.
- [ONT-01] A commit in `src/authoring/` that reuses a spent ID checks `keeper.format#DOC-03` via `LocalId`'s `invariants` link even though `src/documents/` was not edited.

## Rationale
The net diff shows what landed. Commit history only shows how it got there. Neither can say whether an unexpected behavior is correct, so that question goes to a human, and only that question.
