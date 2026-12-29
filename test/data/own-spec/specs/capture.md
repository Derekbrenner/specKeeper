---
schema: 1
id: keeper.capture
kind: behavior
status: draft
title: Sessions as supporting evidence
paths:
  - src/sessions/**
  - src/pipeline/session.ts
  - src/pipeline/session-match.ts
  - src/pipeline/session-outcomes.ts
  - src/model/session.ts
links:
  - {rel: depends_on, target: keeper.git}
  - {rel: depends_on, target: keeper.privacy}
---

## Intent
A coding session explains why a commit changed behavior and records decisions the developer stated out loud, without adding noise.

## Requirements

- [CAP-01] `speckeeper session <export>` imports explicitly. Normalize JSONL records with session_id, event_id, nonnegative integer sequence, actor (user, assistant, tool), text and optional timestamp and revision. Order by sequence, deduplicate by session_id and event_id and store locally only.
- [CAP-02] Match a session to commits by branch, time window and files touched, or by an explicit `--commit`. Show the match and its basis. A session with no matching commit produces nothing.
- [CAP-03] Limit output to two things. Promote an observed rule to confirmed when a user event explicitly states that decision. Propose a rationale line for a rule the matched commit changed.
- [CAP-04] Cite each use by event ID and half-open UTF-8 byte offsets into the stored redacted text. Verify the quoted bytes and that the actor is the user. Assistant text, silence and tool output confirm nothing. A later reversal in the same session cancels the earlier statement.
- [CAP-05] Raise no questions and write no rules from chat alone. When a session statement conflicts with a confirmed rule, attach it as context to a dispute on the same rule if one exists and otherwise ignore it.

## Examples

- [CAP-01] Importing fixtures/session/session.jsonl twice stores three events.
- [CAP-02] The session matches the commit that added src/combat. The same export run against an unrelated repository reports no match and writes nothing.
- [CAP-03] Starting from fixtures/document/expected.md, event e3 confirms LASER-01 and AUTOCANNON-01 and gives fixtures/session/expected.md. HIT-01 stays observed.
- [CAP-04] The laser citation is e3 bytes 22 to 74. The projectile proposal in e1 is cancelled by e3. The assistant's beam statement in e2 is ignored. A quote taken from e2 and attributed to the user fails verification.
- [CAP-05] A session that discusses shields, with no shield code committed, changes no file.

## Rationale
Most of a session is exploration. The commit shows what survived it. The session is worth reading only for the two things a diff cannot hold, the reason and the explicit decision.
