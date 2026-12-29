---
schema: 1
id: keeper.review
kind: behavior
status: draft
title: From evidence to reviewed decisions
links:
  - {rel: depends_on, target: keeper.format}
  - {rel: depends_on, target: keeper.capture}
---

## Intent
Review the smallest independent decision and inspect its source without rereading a session.

## Requirements

- [REV-01] Filter by project and branch before ranking exact IDs, paths, links and PostgreSQL full-text matches ranked with ts_rank_cd over GIN-indexed tsvector fields. Include applicable approved baseline rules. Record supplied versions. Keep experiments branch-local and unknown scope explicit.
- [REV-02] Require each add or amend to carry its proposed requirement text and at least one example. Validate structured claims for actor, scope, modality (proposed, decided, rejected, uncertain), extractor version and source spans. Cite event ID and half-open UTF-8 byte offsets into stored redacted text. Check quoted bytes and attribution. Reject malformed or fabricated citations before review.
- [REV-03] Reconcile across segments, preserving exceptions and displaced claims. Only explicit authorized decisions can support a decision label. Assistant suggestions, silence and observed behavior confer no approval. Clear later reversals displace earlier proposals. Ambiguous conflicts remain questions.
- [REV-04] Display intent, implementation and verification separately. Cite changes by revision, path and hunk and tests by command, revision, name, outcome and observation time. Require a snapshot digest for dirty evidence. Missing, stale or mismatched evidence gives unknown for the requested version. Retain historical observations.
- [REV-05] Group add, amend, supersede, link and question operations by feature and decision. Omit no-change results. Ask only when conflict or dependency blocks a decision. Suppress rejected suggestions until materially new evidence arrives.
- [REV-06] Show before/after text, explanation, cited context, scope and effective policy per operation. Support edit, split, accept, defer and reject. Revalidate edits and flag wording unsupported by the original citation. Mark an example drafted without its own citation as illustrative. Keep a rule and its required example together. Offer every review action as a non-interactive CLI command.
- [REV-07] Track pending, deferred, rejected, approved, stale and applied per operation. Approval binds the exact preview. Edits reset approval. Only approved edits may be written. Rebase remaining operations after partial application and require fresh review for changed previews. Questions alone never write files.

## Examples

- [REV-01] Two branches disagree about lasers. A search on the laser branch excludes the other branch’s proposals and shows the shared approved baseline.
- [REV-02] A quote taken from the assistant and attributed to the user fails. A valid span inside a proposal still requires human judgment about its meaning.
- [REV-03] The all-projectiles idea is visible as displaced on the timeline. Neither that idea nor the assistant’s beam inference appears as an active requirement.
- [REV-04] At revision A a passing damage test supports firing-tick damage only. At B show the pass at A as historical. Autocannon implementation remains unknown at both revisions.
- [REV-05] No question about beam lifetime appears until a dependent effects rule requires an answer. A retry with identical evidence keeps a rejected suggestion hidden.
- [REV-06] Accepting laser damage and deferring autocannon yields one valid patch. The tick-42 example is labeled illustrative because event e3 never mentions tick 42. A script approves and defers by operation ID without a prompt. Splitting off the only laser example fails with a missing-example diagnostic.
- [REV-07] After laser application the deferred autocannon decision remains visible once. Editing its wording presents a new preview and leaves the laser rule intact.

## Rationale
A test can demonstrate a bug. A developer can approve behavior before anyone implements it. Mixing the two gives the reader false confidence.
