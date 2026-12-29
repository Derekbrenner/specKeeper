---
schema: 1
id: keeper.workspace
kind: behavior
status: draft
title: Daily review and audit
links:
  - {rel: depends_on, target: keeper.apply}
  - {rel: depends_on, target: keeper.jobs}
---

## Intent
A developer can trace a rule, inspect its impact and resolve findings without querying PostgreSQL.

## Requirements

- [UI-01] Provide an inbox filterable by session and branch, a searchable reader with backlinks and optional observations, and a timeline with discarded alternatives and read-only policy replay.
- [UI-02] Expand impact one hop at a time, explaining each path and visually separating inferred connections from approved edges.
- [UI-03] Audit IDs, references, required examples, cycles and stale evidence offline. Group by severity and spec. For each finding show locations, impact and proposed resolution. Support suppression with reason and optional expiry.
- [UI-04] Run optional semantic checks separately for contradictions, near duplicates, vagueness and drift. Cite both sides where applicable. Present hypotheses for review and never merge automatically.
- [UI-05] Provide the job dashboard and controls defined in keeper.jobs#JOB-07. Show policy provenance, queue lag, failures, token spend and source pause and replay controls. Distinguish unknown cost from zero.

## Examples

- [UI-01] Selecting LASER-01 opens its rationale and the deciding event. Replaying a stricter policy shows new findings without modifying files.
- [UI-02] An inferred relationship to rendering appears separately and never becomes a saved dependency without approval.
- [UI-03] A missing example points at its rule. An expired suppression reveals the finding again. Suppression cannot bypass validation on write.
- [UI-04] Two similar damage rules with different exceptions remain distinct even if the model suggests a merge.
- [UI-05] A paused provider displays its reason. A reviewer can inspect the winning combat setting and retry a failed job without querying PostgreSQL.

## Rationale
A tentative semantic finding needs a visible source and a way to disagree.
