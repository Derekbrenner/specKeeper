---
schema: 1
id: keeper.jobs
kind: behavior
status: draft
title: Background service and job scheduling
links:
  - {rel: depends_on, target: keeper.capture}
  - {rel: depends_on, target: keeper.git}
  - {rel: depends_on, target: keeper.privacy}
---

> Deferred to gate 4. Written for the draft 0.6 inbox and PostgreSQL design. Revise against the trust-label design before building.

## Intent
Keep review work moving after the developer closes the editor, browser and terminal. Preserve useful work through interruptions and make delays easy to diagnose.

## Default schedule

Apply these defaults to enabled sources only. Allow per-project overrides within user privacy, concurrency and spending limits. Scheduled work uses local time. Nightly means once per night at a configurable time. Model work requires explicit provider setup and permission.

| Job | Trigger | Model use |
|---|---|---|
| Session capture | New activity in an opted-in source | None |
| Git scan | Startup, wake, every 30 seconds from an in-process timer and manual rescan | None |
| Commit analysis | Newly observed commit | Optional for ambiguous impact |
| Integration reconciliation | Tracked integration ref changes, including direct commits and merges | Optional semantic review after deterministic diff |
| Session extraction | Topic or revision boundary, token limit or remaining text at close | Structured extraction |
| Session reconciliation | Explicit close or 15 minutes idle | Semantic review |
| Spec indexing | Markdown changes | None |
| Reference validation | Spec or link changes | None |
| Impact analysis | Requirement changes | Optional for inferred links |
| Contradiction audit | Nightly if enabled | Semantic review |
| Staleness check | Daily | None |
| Retention and cleanup | Daily, respecting configured retention | None |

## Requirements

- [JOB-01] Run one local Node.js service per user across projects. On macOS offer opt-in launchd registration at login, restart after unexpected exit and explicit disable. Keep manual worker mode available. The service runs independently of the UI and coding agents.
- [JOB-02] Use pg-boss on PostgreSQL for all durable jobs. Let pg-boss own delivery state: attempts, next eligible time, priority, heartbeat and expiry. Keep one Drizzle-managed application record per logical job with job ID, project, kind, input reference, deduplication key, visible state, blocking reason, timestamps and sanitized error category. Never copy delivery state into application tables. Enqueue through the same PostgreSQL transaction as the capture checkpoint, passing that transaction to pg-boss. Roll back both if either write fails. Keep private source text out of queue payloads.
- [JOB-03] Schedule the fixed jobs above. Poll Git refs from a timer inside the service and enqueue a job only when a ref moved. Keep capture and deterministic checks available while model jobs wait. Default to at most two concurrent AI jobs across all local projects. Enforce lower project limits, budget checks and user priority before dispatch. A priority change cannot bypass a pause.
- [JOB-04] Let pg-boss claim jobs and recover abandoned work through heartbeats and expiry. Publish in one transaction that confirms the application record is still current and not canceled, writes the result under its unique logical key and records completion. Acknowledge delivery only after that commit. On redelivery, acknowledge an already completed result without repeating its effects. Retry transient failures with bounded backoff. Show terminal failures with replay. Reuse the logical result key across attempts.
- [JOB-05] On startup or wake, reconcile source cursors, Git checkpoints, changed files and overdue schedules. Coalesce missed periodic checks into one catch-up per project and job kind. Preserve every unprocessed source event and reachable commit. Report unavailable history as a gap.
- [JOB-06] Pause affected AI work on missing credentials, exhausted budget or unavailable external processing. Explain the reason and resume eligible work after the restriction clears. Never represent skipped semantic analysis as a clean audit. Offline mode issues zero external model calls.
- [JOB-07] Expose job inspection, pause, resume, retry, cancel and priority controls through the CLI and dashboard. Allow concurrency and spend limits by project within global limits. Show job ID, project, kind, state, wait time, duration, attempts, next retry, blocking reason and known spend. Distinguish pausing source capture from pausing downstream analysis.
- [JOB-08] Cancel queued jobs immediately. For running work request cooperative cancellation and invalidate publication rights. Retain captured inputs and already approved files. Explain that an in-flight provider request may still incur charges. No background analysis job can approve a meaning change.
- [JOB-09] Support a one-shot worker using the same handlers and queue. Drain eligible jobs and report deferred, paused or failed work without waiting for future schedules. Never start a second scheduler or steal a live lease.
- [JOB-10] Require a ready PostgreSQL database and current schema before processing. If unavailable, pause database-dependent work, report the outage and retry with bounded backoff. Resume from durable checkpoints on reconnect. Keep file-only validation available.

## Job states

Pending work becomes running when claimed. A running job completes, waits for retry, pauses, fails or is canceled. A due retry or resumed job returns to pending. Manual replay of a failed job records a new attempt. Canceling an attempt prevents automatic retry of that input until explicit replay or a material input change.

## Examples

- [JOB-01] Enable the service, log in and close the terminal and browser. A selected export still processes. After an unexpected exit the service restarts. Disabling it prevents automatic startup at next login.
- [JOB-02] Kill the service midway through capture. Restart sees either the old cursor or the new cursor with its job. No queue row contains the conversation.
- [JOB-03] Two slow model calls occupy the available slots. A third waits while Git scanning and reference validation complete. Raising its priority moves it ahead of other eligible model work.
- [JOB-04] A worker loses its lease and returns late. Its replacement publishes one review. A repeated transient error eventually shows a failed job with a retry action.
- [JOB-05] After two days asleep, run one overdue staleness check and one Git catch-up scan. Discover all three new local commits even though hundreds of polling intervals elapsed.
- [JOB-06] Exhaust the provider budget during a long session. Capture continues and the inbox shows semantic review pending. Restore budget and resume from stored inputs.
- [JOB-07] Pause analysis for AssetForge. Mass Expansion keeps processing. The dashboard shows queue age and the same job ID and reason as the CLI.
- [JOB-08] Cancel extraction while a provider is responding. Its late response creates no proposal. The original session remains available for explicit replay.
- [JOB-09] Run speckeeper worker --until-idle with one ready validation and a paused audit. The command validates, reports the pause and exits without waiting overnight.
- [JOB-10] At login the worker starts before Docker. The CLI shows waiting for PostgreSQL. Once the existing volume is available, the worker resumes the pending review without duplicating it.

## Rationale
Local processing keeps private sessions and repository access on the developer’s machine. Persistent checkpoints let a sleeping laptop catch up. A separate hosted worker is an optional future deployment for authorized remote sources.
