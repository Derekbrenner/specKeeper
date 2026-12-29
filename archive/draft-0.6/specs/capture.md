---
schema: 1
id: keeper.capture
kind: behavior
status: draft
title: Session capture and recovery
links:
  - {rel: depends_on, target: keeper.privacy}
---

## Intent
A developer can keep coding while extraction is slow, unavailable or interrupted.

## Requirements

- [CAP-01] Initialize a stable local project identity for an existing repository, empty directory or folder without Git. Preview selected source, included material, exclusions, project, worktree and branch before import. Require confirmation on uncertain association. Tail only opted-in sources.
- [CAP-02] Normalize JSONL records with session_id, event_id, nonnegative integer sequence, actor (user, assistant, tool), text and optional timestamp and revision. Order by sequence. Deduplicate by project, source, session_id and event_id. Flag conflicting content or sequence collisions without replacing the original.
- [CAP-03] Commit redacted events, cursor and pending work together, independently of model availability. Buffer an incomplete trailing record while tailing. For a completed export accept a valid final record without newline and report invalid records at their location.
- [CAP-04] Segment by topic and revision within a configurable token budget, carrying unresolved decisions and source references forward. Reconcile the full session on explicit close or 15 minutes of inactivity. Importing a completed export closes its session immediately. Later events reopen it and invalidate affected pending reviews.
- [CAP-05] Run each pipeline stage as a fixed, at-least-once job. Delivery, expiry and retry follow the job contract. Deduplicate results by project, worktree and branch scope, stage, input digest, document versions, policy, extractor and model configuration. Publish one visible result per logical change.
- [CAP-06] Keep ingestion available while downstream work is retrying, failed or paused. Replay downstream stages from stored events alone. Audit failures remain visible independently.

## Examples

- [CAP-01] An export with no repository metadata waits for project confirmation. A confirmed non-Git folder shows unknown revision and remains usable.
- [CAP-02] Reading the same three events twice stores three. A changed event with the same key stops cursor advancement at that record and reports its line.
- [CAP-03] A crash before commit leaves the old cursor and no partial jobs. Completing a split line after restart stores that event once.
- [CAP-04] Importing the three-event export and draining the worker once yields the reconciled proposal with no idle wait. A reversal after idle closure removes the earlier suggestion from the actionable inbox. If already applied, it produces a new review.
- [CAP-05] Two workers finish the same expired job. A uniqueness check leaves one proposal. Separate branches retain separate results.
- [CAP-06] With extraction paused for nine simulated hours, captured unique event count equals the input count. Resume and replay give the same operation set as uninterrupted fixture processing.

## Rationale
The durable boundary is capture. Replaying downstream work must never require the user to reconstruct a conversation.
