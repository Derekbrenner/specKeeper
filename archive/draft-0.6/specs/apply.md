---
schema: 1
id: keeper.apply
kind: behavior
status: draft
title: Policy and safe file changes
links:
  - {rel: depends_on, target: keeper.review}
  - {rel: depends_on, target: keeper.privacy}
---

## Intent
A reviewer can predict exactly what will change and recover after an interruption.

## Requirements

- [APP-01] Resolve defaults, user settings, project .speckeeper/rules.toml and nested .speckeeper/rules.toml files down to the target directory. Apply general then kind-specific keys at each level. Override scalars, merge maps recursively and replace lists. Enforce user privacy ceilings and schema minima.
- [APP-02] Preview effective values, winning sources and affected documents. Duplicate keys or invalid policies block writes in scope. Default meaning changes to manual review. Permit only explicitly allowed mechanical automation. Age triggers review only.
- [APP-03] Serialize SpecKeeper writers per worktree. Bind a single-file operation set to its file digest, scope, policy revision and preview. Verify these and validate the candidate document and affected graph before writing. Mark divergence stale and regenerate for review. Never auto-commit. Digests are SHA-256 over raw file bytes.
- [APP-04] Durably journal operation IDs, actor, disposition, reason, time, old and new digests and recovery data. Flush a sibling temporary file, recheck the target immediately before atomic replacement, persist the directory change where supported and finish bookkeeping idempotently.
- [APP-05] On recovery finalize a matching new digest, retry an unchanged old digest only after fresh safety checks, and stop on any third value for manual reconciliation. Support inverse patches under the same checks, recording undo separately.
- [APP-06] Place edits deterministically. An add appends the requirement after the last item in Requirements and each example after the last item in Examples, copying the list marker and line ending of the preceding item. An amend replaces only the bytes of its own item. Identical inputs produce identical bytes.

## Examples

- [APP-01] Combat replaces required_sections with Intent, Requirements, Examples and Rationale. Its sibling keeps the inherited list. A repository request for external processing cannot enable transmission.
- [APP-02] An invalid combat policy blocks a weapon edit while another directory remains writable. A 91-day-old rule at a 90-day threshold remains accepted.
- [APP-03] An unrelated comment added after preview blocks apply without losing the comment. Switching branches or changing policy also blocks the old preview.
- [APP-04] Killing the process after rename but before the PostgreSQL review transaction commits leaves the new bytes on disk. Restart records one applied review and creates no second rule.
- [APP-05] An edit after a crash gives a third digest and remains untouched. Undo after an intervening edit also stops for review.
- [APP-06] Applying the laser operation to fixtures/before.md gives fixtures/after.md byte for byte. The same operation on a CRLF copy ends both new lines in CRLF.

## Rationale
A database transaction cannot commit a filesystem rename with its review record. A journal makes the intermediate states explicit.
