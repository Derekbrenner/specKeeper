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
  UPKEEP-10: { feature: upkeep }
---

## Intent
Every code change that reaches the main branch is audited against the spec. Often a person or agent has already updated the spec, and the audit only verifies it. When they have not, the audit writes the update and pushes it to the same branch. A person is needed only where code and a human decision disagree.

## Requirements
- [UPKEEP-01] Once a person has turned upkeep on for a project and chosen the branch it follows, such as main, every code change that reaches that branch on the Git remote is audited against the spec without asking, whether it was committed directly or merged and whoever made it; a project without a remote cannot turn it on.
- [UPKEEP-02] `speckeeper upkeep` fetches the followed branch, does the audit that is due for one project and exits, so the running workspace, a scheduler or a person can start it with the same result.
- [UPKEEP-03] Upkeep works in a separate worktree that it removes afterwards, and apart from the fast-forward of UPKEEP-10 never changes the developer's checked-out files, staged changes or branches.
- [UPKEEP-04] When an audit changes the spec, upkeep pushes one commit straight to the followed branch, with no pull request; the commit holds only spec and evidence files, and its message names the commit range, the run and any dispute.
- [UPKEEP-05] Upkeep pushes with the Git sign-in already on the machine and stores no credential; when the branch moved in the meantime it fetches and audits what was added before it tries again, it never force-pushes, and a push that fails leaves the commits due with the reason.
- [UPKEEP-06] Upkeep rewrites, adds and retires observed rules on its own, but a code change that contradicts a confirmed rule only marks that rule disputed, and the dispute waits in the inbox for a person.
- [UPKEEP-07] Commits that arrive together, or while the machine was off, are audited as one range by their net change.
- [UPKEEP-08] A code change that comes with its own spec change is audited like any other; when the spec already says what the code does, the run is recorded as verified and nothing is committed except citations it renewed, and a commit that changes only spec files, upkeep's own included, is never audited.
- [UPKEEP-09] Turning upkeep on shows what it will send, commit and push and sets a daily spend limit; a run that reaches the limit, fails or is paused leaves its commits due, says so, and is never shown as up to date.
- [UPKEEP-10] When the followed branch has new commits, upkeep fast-forwards the developer's local copy of it when no local commit or edit would be lost; otherwise it leaves the copy alone and says what to run to catch up.

## Examples
- [UPKEEP-01] A teammate merges a feature branch into main on GitHub and never opens SpecKeeper: the next upkeep run audits that merge. A commit on local main is audited once it is pushed. Where upkeep is off, nothing runs.
- [UPKEEP-02] With three new commits on main and the workspace closed, a scheduled `speckeeper upkeep` fetches and audits them and exits. Run again at once, it reports nothing due and sends nothing to a model.
- [UPKEEP-03] The developer is on a feature branch with weapons.md half edited and two files staged while upkeep updates the same document: afterwards their edits, staged files and branch are exactly as they were.
- [UPKEEP-04] An audit of a1 to c3 adds one commit to main with weapons.md and its evidence file, and its message names a1..c3, the run and the dispute on LASER-01.
- [UPKEEP-05] A teammate pushes d4 during the audit of a1 to c3: the push is refused, d4 is audited too, and the result is pushed on top of d4. Where main is protected and refuses the push, status shows the commits as due and says why.
- [UPKEEP-06] A commit delays laser damage by a tick. Observed AUTOCANNON-01 is rewritten where it changed; confirmed LASER-01 keeps its text, is marked disputed on main and appears in the inbox.
- [UPKEEP-07] Five commits land overnight, the last undoing the first: one run in the morning covers all five and reports nothing for the undone change.
- [UPKEEP-08] An agent changed laser damage and updated LASER-01 but missed AUTOCANNON-01, which the same commit changed: the audit updates AUTOCANNON-01. Had both been updated, the run would read verified and main would not move. Upkeep's own commit starts no audit.
- [UPKEEP-09] The limit is reached at noon with two commits left: status shows two commits due and the reason, and the first run the next day covers them.
- [UPKEEP-10] Local main has no commits of its own and no edits to the files that changed: it moves to the audited commit. With one unpushed commit on local main, nothing moves and the workspace and the command suggest `git pull --rebase`.

## Flow
1. The running workspace, a scheduler or a person starts upkeep. It fetches and sees that the followed branch moved.
2. It takes the commits since the last audit as one range and makes a separate worktree.
3. Sync compares the net change with the spec there. Tests whose rule or content changed are rechecked (keeper.checks).
4. Citations that are stale after that are renewed (keeper.citations).
5. Nothing to change: the range is recorded as verified. Otherwise the spec and evidence files are committed and pushed to the followed branch.
6. The worktree is removed, and the developer's local copy of the branch is fast-forwarded when that is safe.
7. The developer settles any dispute from the inbox.

A feature branch carries its own spec changes and is audited when it reaches the followed branch. It gets upkeep's commits at its next merge or rebase.

## Boundaries
Upkeep never changes source code or tests, never opens a pull request, never touches a feature branch and never settles a dispute. It does not replace writing the spec first: planned work still starts from the spec, where a conflict is cheapest to find.
