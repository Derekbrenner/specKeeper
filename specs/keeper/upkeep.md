---
schema: 1
id: keeper.upkeep
kind: behavior
status: draft
title: Unattended upkeep of the spec
paths:
  - src/server/automatic.ts
links:
  - {rel: depends_on, target: keeper.git}
  - {rel: depends_on, target: keeper.apply}
  - {rel: depends_on, target: keeper.privacy}
  - {rel: related_to, target: keeper.workspace}
rule_tags:
  UPKEEP-01: { feature: upkeep }
  UPKEEP-02: { feature: upkeep }
  UPKEEP-03: { feature: upkeep }
  UPKEEP-04: { feature: upkeep }
  UPKEEP-05: { feature: upkeep }
  UPKEEP-06: { feature: upkeep }
  UPKEEP-07: { feature: upkeep }
  UPKEEP-08: { feature: upkeep }
  UPKEEP-09: { feature: upkeep }
---

## Intent
Work that goes through the spec tools keeps the spec current by itself. Commits made without them, by a person or an agent, do not. Upkeep notices those commits, updates the spec from them away from the developer's checkout, and proposes the result as commits of its own. A person is needed only where code and a human decision disagree.

## Requirements
- [UPKEEP-01] Once a person has turned upkeep on for a project and chosen the branch it follows, every new commit on that branch is taken up without asking, whoever or whatever made it.
- [UPKEEP-02] `speckeeper upkeep` does the upkeep that is due for one project and exits, so the running workspace, a scheduler or a person can start it with the same result.
- [UPKEEP-03] Upkeep works in a separate worktree that it removes afterwards, and never changes the developer's checked-out files, staged changes or current branch.
- [UPKEEP-04] Upkeep commits its result to a branch of its own, never to the branch it follows, and each commit holds only spec and evidence files and names the commit range and the run that produced it.
- [UPKEEP-05] Publishing is a separate opt-in: when it is on, upkeep pushes its branch and keeps one open pull request up to date, using the Git and GitHub sign-in already on the machine, and it stores no credential, never force-pushes and never merges.
- [UPKEEP-06] Upkeep rewrites, adds and retires observed rules on its own, but a commit that contradicts a confirmed rule only marks that rule disputed, and the pull request lists each dispute with what the code did before and after.
- [UPKEEP-07] Commits that arrive together are handled as one range by their net change, and while an earlier upkeep result is not merged yet, the next run builds on it.
- [UPKEEP-08] Upkeep makes no commit when the spec already says what the code does, and its own commits and other spec-only commits never cause a model request.
- [UPKEEP-09] Turning upkeep on shows what it will send and do and sets a daily spend limit; a run that reaches the limit, fails or is paused leaves its commits due, says so, and is never shown as up to date.

## Examples
- [UPKEEP-01] A teammate commits a laser damage change by hand and never opens SpecKeeper: the next upkeep run covers that commit. In a project where upkeep is off, nothing runs.
- [UPKEEP-02] With three new commits and the workspace closed, a scheduled `speckeeper upkeep` handles them and exits. Run again at once, it reports nothing due and sends nothing to a model.
- [UPKEEP-03] The developer has weapons.md half edited and two files staged while upkeep updates the same document: afterwards their edits, staged files and branch are exactly as they were.
- [UPKEEP-04] Following main, a run over commits a1 to c3 adds one commit to the upkeep branch with weapons.md and its evidence file, and its message names a1..c3 and the run. main has not moved.
- [UPKEEP-05] Two runs in one day leave one pull request with two commits. With publishing off, the commits stay local. With GitHub signed out, the local commit is kept and the run says the push failed and why.
- [UPKEEP-06] A commit delays laser damage by a tick. Observed AUTOCANNON-01 is rewritten where it changed; confirmed LASER-01 keeps its text, is marked disputed and is listed first in the pull request.
- [UPKEEP-07] Five commits land in a minute, the last undoing the first: one run covers all five and reports nothing for the undone change. A run the next day adds its commit on top of the unmerged one and does not repeat its findings.
- [UPKEEP-08] An agent changed laser damage and updated LASER-01 in the same commit: upkeep finds nothing to change and commits nothing. Merging the upkeep pull request starts no analysis.
- [UPKEEP-09] The limit is reached at noon with two commits left: status shows two commits due and the reason, and the first run the next day covers them.

## Flow

1. A trigger starts upkeep: the running workspace sees a new commit, or a scheduler or a person runs the command.
2. Upkeep takes the commits since the last upkeep as one range and makes a separate worktree.
3. Sync analyzes the net change there. Tests whose rule or content changed are rechecked (keeper.checks).
4. Changed spec and evidence files are committed to the upkeep branch, and the worktree is removed.
5. When publishing is on, the branch is pushed and its pull request opened or updated.
6. The developer merges it, and settles any dispute it lists.

## Boundaries

Upkeep never changes source code or tests, never merges, and never settles a dispute. It does not replace writing the spec first: planned work still starts from the spec, where a conflict is cheapest to find.
