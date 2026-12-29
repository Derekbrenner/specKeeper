---
schema: 1
id: keeper.git
kind: behavior
status: draft
title: Commit and merge review
links:
  - {rel: depends_on, target: keeper.review}
  - {rel: depends_on, target: keeper.privacy}
---

## Intent
Catch changes to shipped behavior even when the developer never captured a coding session. Give reviewers a way to distinguish an undocumented decision from a regression.

## Requirements

- [GIT-01] On opt-in, show the repository, tracked branches and integration ref. Prefer an explicit project setting, then the remote default branch. Ask if ambiguous. Label local and remote-tracking refs separately. Start at the confirmed tip and offer explicit historical backfill.
- [GIT-02] Inspect local refs at worker startup, periodically and on manual rescan. Record the last successful scan time and observed revision. Read committed trees independently of checkout state. Never fetch implicitly, change branches, install hooks or block a commit. Report remote freshness as unknown without a confirmed fetch.
- [GIT-03] Track each new reachable commit by repository and full object ID, with parents, subject, paths and permitted hunk references. Track branch membership separately. Scan opted-in feature branches for preliminary findings. Treat messages as hints. Analyze code, interfaces, tests, migrations and spec diffs even without chat.
- [GIT-04] For a merge into the integration branch, compare the merge tree to its first parent, including conflict resolutions. For direct, squashed or rebased commits inspect each landed delta. For a fast-forward keep individual history. Reconcile all changes against the net diff from the previous integration tip to the new tip before notifying. Do not infer a PR or merge method from history alone.
- [GIT-05] Retrieve candidate rules from explicit IDs, path mappings, symbols, tests, search and dependencies. Compare against accepted specs at the landed revision, including edits in the same change. Show why each candidate matched. Treat unmapped observable behavior as a possible coverage gap. Distinguish no relevant change from incomplete analysis.
- [GIT-06] Classify a finding as covered, possible missing rule, possible contradiction, evidence update only, no spec impact or needs investigation. Surface actionable findings with before/after behavior, revision, path, hunk and affected rules. Offer to propose a spec edit, flag a possible implementation bug, dismiss with reason or defer. A commit, merge or changed test alone cannot authorize an intent change or prove a test passed.
- [GIT-07] Group by feature and affected rule or candidate behavior. Attach session, branch and integration evidence to an existing review when equivalent. Preserve distinct exceptions and ambiguous matches. Reevaluate pending findings on revert or replacement. Never undo approved text automatically.
- [GIT-08] Persist per-ref checkpoints and pending jobs atomically. Deduplicate replay and keep analysis progress separate from capture. On missing history or non-ancestor movement, show a coverage gap, invalidate affected conclusions and require a confirmed rescan range or new baseline. Preserve prior evidence with its original revision.
- [GIT-09] Apply source exclusions and redaction to Git inputs. Keep raw diffs local by default. Attach proposals to the analyzed revision and spec digest. Revalidate on ref movement and apply only in the intended worktree through normal review. Index spec-only commits without proposing the same edit again.

## Examples

- [GIT-01] AssetForge resolves to origin/main. A different project explicitly tracks master. A fresh baseline creates no historical inbox flood.
- [GIT-02] While a feature branch has uncommitted work, another tool fetches origin/main. The next scan examines the fetched tree without touching the working files.
- [GIT-03] A commit titled “adding” introduces a new sign-in route and tests. The scanner finds the authentication area even with no transcript.
- [GIT-04] A branch changes laser timing twice. The merge resolution restores firing-tick damage but changes autocannon timing. The integration review surfaces only the surviving autocannon change. A squash with the same final tree gives the same behavior finding.
- [GIT-05] A direct commit adds a new weapon and an accepted matching requirement and example. Show the covering rule. If binary-only evidence prevents assessment, show incomplete coverage.
- [GIT-06] LASER-01 says firing tick. The landed diff schedules damage one tick later. Ask whether this is an intended delay or a regression. Choosing regression leaves LASER-01 unchanged.
- [GIT-07] One decision appears in chat, two feature commits and a squash on main. Show one review with all matched sources. A revert before review clears the obsolete suggestion and leaves a timeline entry.
- [GIT-08] Crash after checkpoint commit, restart and observe one pending analysis. A later force-push replacing the checkpoint produces a visible gap instead of a clean report.
- [GIT-09] A reviewed patch lands in specs/ alone. Refresh the index without opening another proposal. A stale preview on a different worktree cannot apply.

## Rationale
Commit history explains how code evolved. The integration diff establishes what actually landed. Neither can decide whether an unexpected behavior is correct.
