# SpecKeeper · Complete project specification

**Draft 0.6 · Read-only preview.** All nine source documents are drafts. No requirements have been approved. Follow the source links to edit.

## Contents

1. [SpecKeeper](#product)
2. [Portable design records](#format)
3. [Session capture and recovery](#capture)
4. [From evidence to reviewed decisions](#review)
5. [Commit and merge review](#git)
6. [Background service and job scheduling](#jobs)
7. [Policy and safe file changes](#apply)
8. [Local control and data lifecycle](#privacy)
9. [Daily review and audit](#workspace)

<a id="product"></a>

## 1. SpecKeeper

[Source](specs/product.md) · Draft

### Intent
After a coding session or an update to the integration branch, return to a short list of decisions, inspect the evidence and publish only the changes you trust. A future engineer should be able to rebuild behavior from approved specifications and examples without the original chat.

### Requirements
- **keeper.product#LOCAL-01** Support one developer working across agents, repositories and branches. Provide a local CLI, independent worker and optional browser workspace. Start from an exported session without requiring a live integration.
- **keeper.product#TRUST-01** Every proposed meaning change needs inspectable evidence and human approval. Every approved rule needs a stable address. Implementation and test results are separate observations.
- **keeper.product#VALUE-01** Measure active review minutes by session, unsupported accepted claims, missed decisions, repeated questions and provider cost per accepted change. Use human labels for correctness. Report counts and denominators, including sessions with zero accepted changes.

- **keeper.product#GIT-01** Review commits and merges independently of session capture. Link changes to affected requirements and surface potential drift without silently rewriting intent.
- **keeper.product#BOOK-01** Present one coherent project specification from one or more source documents. Support both a small single-file project and a growing feature hierarchy.

### Boundaries
Exclude remote collaboration, prompt orchestration, a general workflow editor, automated project regeneration and semantic auto-approval from v1. Use the rebuild exercise as an evaluation only.

### Rationale
The useful output is a decision another developer can act on after the conversation disappears. Counting generated pages would reward noise.

<a id="format"></a>

## 2. Portable design records

[Source](specs/format.md) · Draft

### Intent
A developer can recover the approved design, including its rationale, from the project files alone.

### Requirements

- **keeper.format#DOC-01** Read UTF-8 Markdown under specs/ with YAML front matter. Require integer schema 1, project-unique id matching `^[a-z][a-z0-9_.-]*$`, nonblank title, kind (product, behavior, architecture, implementation, decision) and status (draft, accepted, superseded, retired). Preserve IDs across moves.
- **keeper.format#DOC-02** Require nonempty Intent for accepted documents. Accepted behavior files also require Requirements and Examples. Each requirement starts a list item with a unique local ID matching `^[A-Z][A-Z0-9_-]*$` in brackets. Require at least one same-ID example and reject orphan examples. Parse section headings and list items outside code blocks.
- **keeper.format#DOC-03** Address a rule as doc#ID. Preserve its ID for equivalent wording. For a replacement meaning, move the old rule and examples to History, allocate a fresh ID and record a supersedes edge. Allocate a new ID as its prefix plus the next number above every active or archived ID with that prefix, zero-padded to at least two digits. Never reuse an archived ID. Only active requirements in accepted files supply current intent.
- **keeper.format#DOC-04** Resolve links from the document or optional local statement field `from` to a document or statement `target`. Allow depends_on, refines, related_to and supersedes. Require resolved endpoints for accepted files. Reject cycles within supersedes or within refines, report dependency cycles for review and allow mutual related_to.
- **keeper.format#DOC-05** Keep malformed files in place, excluded from current retrieval with path and line diagnostics. Open unknown schema versions read-only. Validate without a database, Git, external network or model access. Preserve unknown fields, custom sections, comments and all bytes outside approved spans.
- **keeper.format#DOC-06** Store approved rationale, exceptions and desired examples in Markdown. Export accepted design with referenced history as needed and an optional sanitized evidence manifest. Exclude conversations, credentials and private review records.

- **keeper.format#DOC-07** Allow one source file initially. Split by independently reviewed behavior. Keep each rule, examples and rationale together under one owning document. Link to shared rules by ID. Preserve existing document IDs on moves and require explicit reference migration if extracting rules into a new document.
- **keeper.format#DOC-08** Generate a read-only project view and Markdown export outside specs/ from a consistent snapshot. Put product intent first, then group by path in stable order. Include a contents list, source links and qualified IDs. Default to accepted current content. Label draft previews and flag invalid or missing sources. Never reindex the generated copy as canonical.

### Examples

- **keeper.format#DOC-01** Moving weapons.md to combat/ retains combat.weapons. A second file with that ID reports both paths and blocks targeting either.
- **keeper.format#DOC-02** Two LASER-01 examples satisfy one LASER-01 requirement. Removing both blocks acceptance even if a fenced snippet contains the tag.
- **keeper.format#DOC-03** Replacing firing-tick damage with next-tick damage leaves LASER-01 readable in History. Only LASER-02 appears in current results.
- **keeper.format#DOC-04** An edge `{from: LASER-02, rel: supersedes, target: combat.weapons#LASER-01}` resolves to History. Adding the reverse edge fails validation.
- **keeper.format#DOC-05** A clone containing schema 2 beside a valid schema 1 file reports the unsupported version and still reads the valid file. Editing the valid rule preserves its surrounding CRLF bytes.
- **keeper.format#DOC-06** A fresh checkout explains why visual timing is independent of damage. An example alone shows no test result.

- **keeper.format#DOC-07** Weapon timing and beam rendering can change independently. Keep firing-tick damage in combat.weapons and link to it from rendering.effects. Moving weapons.md into combat/ preserves the address.
- **keeper.format#DOC-08** A reader searches the combined view for combat.weapons#LASER-01 and follows its source link. Regenerating unchanged inputs produces identical output. An all-draft project shows no accepted rules until draft preview is selected.

### Rationale
Stable addresses let another session find a decision after a file move. Keeping historical text addressable makes reversals explainable.

<a id="capture"></a>

## 3. Session capture and recovery

[Source](specs/capture.md) · Draft

### Intent
A developer can keep coding while extraction is slow, unavailable or interrupted.

### Requirements

- **keeper.capture#CAP-01** Initialize a stable local project identity for an existing repository, empty directory or folder without Git. Preview selected source, included material, exclusions, project, worktree and branch before import. Require confirmation on uncertain association. Tail only opted-in sources.
- **keeper.capture#CAP-02** Normalize JSONL records with session_id, event_id, nonnegative integer sequence, actor (user, assistant, tool), text and optional timestamp and revision. Order by sequence. Deduplicate by project, source, session_id and event_id. Flag conflicting content or sequence collisions without replacing the original.
- **keeper.capture#CAP-03** Commit redacted events, cursor and pending work together, independently of model availability. Buffer an incomplete trailing record while tailing. For a completed export accept a valid final record without newline and report invalid records at their location.
- **keeper.capture#CAP-04** Segment by topic and revision within a configurable token budget, carrying unresolved decisions and source references forward. Reconcile the full session on explicit close or 15 minutes of inactivity. Importing a completed export closes its session immediately. Later events reopen it and invalidate affected pending reviews.
- **keeper.capture#CAP-05** Run each pipeline stage as a fixed, at-least-once job. Delivery, expiry and retry follow the job contract. Deduplicate results by project, worktree and branch scope, stage, input digest, document versions, policy, extractor and model configuration. Publish one visible result per logical change.
- **keeper.capture#CAP-06** Keep ingestion available while downstream work is retrying, failed or paused. Replay downstream stages from stored events alone. Audit failures remain visible independently.

### Examples

- **keeper.capture#CAP-01** An export with no repository metadata waits for project confirmation. A confirmed non-Git folder shows unknown revision and remains usable.
- **keeper.capture#CAP-02** Reading the same three events twice stores three. A changed event with the same key stops cursor advancement at that record and reports its line.
- **keeper.capture#CAP-03** A crash before commit leaves the old cursor and no partial jobs. Completing a split line after restart stores that event once.
- **keeper.capture#CAP-04** Importing the three-event export and draining the worker once yields the reconciled proposal with no idle wait. A reversal after idle closure removes the earlier suggestion from the actionable inbox. If already applied, it produces a new review.
- **keeper.capture#CAP-05** Two workers finish the same expired job. A uniqueness check leaves one proposal. Separate branches retain separate results.
- **keeper.capture#CAP-06** With extraction paused for nine simulated hours, captured unique event count equals the input count. Resume and replay give the same operation set as uninterrupted fixture processing.

### Rationale
The durable boundary is capture. Replaying downstream work must never require the user to reconstruct a conversation.

<a id="review"></a>

## 4. From evidence to reviewed decisions

[Source](specs/review.md) · Draft

### Intent
Review the smallest independent decision and inspect its source without rereading a session.

### Requirements

- **keeper.review#REV-01** Filter by project and branch before ranking exact IDs, paths, links and PostgreSQL full-text matches ranked with ts_rank_cd over GIN-indexed tsvector fields. Include applicable approved baseline rules. Record supplied versions. Keep experiments branch-local and unknown scope explicit.
- **keeper.review#REV-02** Require each add or amend to carry its proposed requirement text and at least one example. Validate structured claims for actor, scope, modality (proposed, decided, rejected, uncertain), extractor version and source spans. Cite event ID and half-open UTF-8 byte offsets into stored redacted text. Check quoted bytes and attribution. Reject malformed or fabricated citations before review.
- **keeper.review#REV-03** Reconcile across segments, preserving exceptions and displaced claims. Only explicit authorized decisions can support a decision label. Assistant suggestions, silence and observed behavior confer no approval. Clear later reversals displace earlier proposals. Ambiguous conflicts remain questions.
- **keeper.review#REV-04** Display intent, implementation and verification separately. Cite changes by revision, path and hunk and tests by command, revision, name, outcome and observation time. Require a snapshot digest for dirty evidence. Missing, stale or mismatched evidence gives unknown for the requested version. Retain historical observations.
- **keeper.review#REV-05** Group add, amend, supersede, link and question operations by feature and decision. Omit no-change results. Ask only when conflict or dependency blocks a decision. Suppress rejected suggestions until materially new evidence arrives.
- **keeper.review#REV-06** Show before/after text, explanation, cited context, scope and effective policy per operation. Support edit, split, accept, defer and reject. Revalidate edits and flag wording unsupported by the original citation. Mark an example drafted without its own citation as illustrative. Keep a rule and its required example together. Offer every review action as a non-interactive CLI command.
- **keeper.review#REV-07** Track pending, deferred, rejected, approved, stale and applied per operation. Approval binds the exact preview. Edits reset approval. Only approved edits may be written. Rebase remaining operations after partial application and require fresh review for changed previews. Questions alone never write files.

### Examples

- **keeper.review#REV-01** Two branches disagree about lasers. A search on the laser branch excludes the other branch’s proposals and shows the shared approved baseline.
- **keeper.review#REV-02** A quote taken from the assistant and attributed to the user fails. A valid span inside a proposal still requires human judgment about its meaning.
- **keeper.review#REV-03** The all-projectiles idea is visible as displaced on the timeline. Neither that idea nor the assistant’s beam inference appears as an active requirement.
- **keeper.review#REV-04** At revision A a passing damage test supports firing-tick damage only. At B show the pass at A as historical. Autocannon implementation remains unknown at both revisions.
- **keeper.review#REV-05** No question about beam lifetime appears until a dependent effects rule requires an answer. A retry with identical evidence keeps a rejected suggestion hidden.
- **keeper.review#REV-06** Accepting laser damage and deferring autocannon yields one valid patch. The tick-42 example is labeled illustrative because event e3 never mentions tick 42. A script approves and defers by operation ID without a prompt. Splitting off the only laser example fails with a missing-example diagnostic.
- **keeper.review#REV-07** After laser application the deferred autocannon decision remains visible once. Editing its wording presents a new preview and leaves the laser rule intact.

### Rationale
A test can demonstrate a bug. A developer can approve behavior before anyone implements it. Mixing the two gives the reader false confidence.

<a id="git"></a>

## 5. Commit and merge review

[Source](specs/git.md) · Draft

### Intent
Catch changes to shipped behavior even when the developer never captured a coding session. Give reviewers a way to distinguish an undocumented decision from a regression.

### Requirements

- **keeper.git#GIT-01** On opt-in, show the repository, tracked branches and integration ref. Prefer an explicit project setting, then the remote default branch. Ask if ambiguous. Label local and remote-tracking refs separately. Start at the confirmed tip and offer explicit historical backfill.
- **keeper.git#GIT-02** Inspect local refs at worker startup, periodically and on manual rescan. Record the last successful scan time and observed revision. Read committed trees independently of checkout state. Never fetch implicitly, change branches, install hooks or block a commit. Report remote freshness as unknown without a confirmed fetch.
- **keeper.git#GIT-03** Track each new reachable commit by repository and full object ID, with parents, subject, paths and permitted hunk references. Track branch membership separately. Scan opted-in feature branches for preliminary findings. Treat messages as hints. Analyze code, interfaces, tests, migrations and spec diffs even without chat.
- **keeper.git#GIT-04** For a merge into the integration branch, compare the merge tree to its first parent, including conflict resolutions. For direct, squashed or rebased commits inspect each landed delta. For a fast-forward keep individual history. Reconcile all changes against the net diff from the previous integration tip to the new tip before notifying. Do not infer a PR or merge method from history alone.
- **keeper.git#GIT-05** Retrieve candidate rules from explicit IDs, path mappings, symbols, tests, search and dependencies. Compare against accepted specs at the landed revision, including edits in the same change. Show why each candidate matched. Treat unmapped observable behavior as a possible coverage gap. Distinguish no relevant change from incomplete analysis.
- **keeper.git#GIT-06** Classify a finding as covered, possible missing rule, possible contradiction, evidence update only, no spec impact or needs investigation. Surface actionable findings with before/after behavior, revision, path, hunk and affected rules. Offer to propose a spec edit, flag a possible implementation bug, dismiss with reason or defer. A commit, merge or changed test alone cannot authorize an intent change or prove a test passed.
- **keeper.git#GIT-07** Group by feature and affected rule or candidate behavior. Attach session, branch and integration evidence to an existing review when equivalent. Preserve distinct exceptions and ambiguous matches. Reevaluate pending findings on revert or replacement. Never undo approved text automatically.
- **keeper.git#GIT-08** Persist per-ref checkpoints and pending jobs atomically. Deduplicate replay and keep analysis progress separate from capture. On missing history or non-ancestor movement, show a coverage gap, invalidate affected conclusions and require a confirmed rescan range or new baseline. Preserve prior evidence with its original revision.
- **keeper.git#GIT-09** Apply source exclusions and redaction to Git inputs. Keep raw diffs local by default. Attach proposals to the analyzed revision and spec digest. Revalidate on ref movement and apply only in the intended worktree through normal review. Index spec-only commits without proposing the same edit again.

### Examples

- **keeper.git#GIT-01** AssetForge resolves to origin/main. A different project explicitly tracks master. A fresh baseline creates no historical inbox flood.
- **keeper.git#GIT-02** While a feature branch has uncommitted work, another tool fetches origin/main. The next scan examines the fetched tree without touching the working files.
- **keeper.git#GIT-03** A commit titled “adding” introduces a new sign-in route and tests. The scanner finds the authentication area even with no transcript.
- **keeper.git#GIT-04** A branch changes laser timing twice. The merge resolution restores firing-tick damage but changes autocannon timing. The integration review surfaces only the surviving autocannon change. A squash with the same final tree gives the same behavior finding.
- **keeper.git#GIT-05** A direct commit adds a new weapon and an accepted matching requirement and example. Show the covering rule. If binary-only evidence prevents assessment, show incomplete coverage.
- **keeper.git#GIT-06** LASER-01 says firing tick. The landed diff schedules damage one tick later. Ask whether this is an intended delay or a regression. Choosing regression leaves LASER-01 unchanged.
- **keeper.git#GIT-07** One decision appears in chat, two feature commits and a squash on main. Show one review with all matched sources. A revert before review clears the obsolete suggestion and leaves a timeline entry.
- **keeper.git#GIT-08** Crash after checkpoint commit, restart and observe one pending analysis. A later force-push replacing the checkpoint produces a visible gap instead of a clean report.
- **keeper.git#GIT-09** A reviewed patch lands in specs/ alone. Refresh the index without opening another proposal. A stale preview on a different worktree cannot apply.

### Rationale
Commit history explains how code evolved. The integration diff establishes what actually landed. Neither can decide whether an unexpected behavior is correct.

<a id="jobs"></a>

## 6. Background service and job scheduling

[Source](specs/jobs.md) · Draft

### Intent
Keep review work moving after the developer closes the editor, browser and terminal. Preserve useful work through interruptions and make delays easy to diagnose.

### Default schedule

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

### Requirements

- **keeper.jobs#JOB-01** Run one local Node.js service per user across projects. On macOS offer opt-in launchd registration at login, restart after unexpected exit and explicit disable. Keep manual worker mode available. The service runs independently of the UI and coding agents.
- **keeper.jobs#JOB-02** Use pg-boss on PostgreSQL for all durable jobs. Let pg-boss own delivery state: attempts, next eligible time, priority, heartbeat and expiry. Keep one Drizzle-managed application record per logical job with job ID, project, kind, input reference, deduplication key, visible state, blocking reason, timestamps and sanitized error category. Never copy delivery state into application tables. Enqueue through the same PostgreSQL transaction as the capture checkpoint, passing that transaction to pg-boss. Roll back both if either write fails. Keep private source text out of queue payloads.
- **keeper.jobs#JOB-03** Schedule the fixed jobs above. Poll Git refs from a timer inside the service and enqueue a job only when a ref moved. Keep capture and deterministic checks available while model jobs wait. Default to at most two concurrent AI jobs across all local projects. Enforce lower project limits, budget checks and user priority before dispatch. A priority change cannot bypass a pause.
- **keeper.jobs#JOB-04** Let pg-boss claim jobs and recover abandoned work through heartbeats and expiry. Publish in one transaction that confirms the application record is still current and not canceled, writes the result under its unique logical key and records completion. Acknowledge delivery only after that commit. On redelivery, acknowledge an already completed result without repeating its effects. Retry transient failures with bounded backoff. Show terminal failures with replay. Reuse the logical result key across attempts.
- **keeper.jobs#JOB-05** On startup or wake, reconcile source cursors, Git checkpoints, changed files and overdue schedules. Coalesce missed periodic checks into one catch-up per project and job kind. Preserve every unprocessed source event and reachable commit. Report unavailable history as a gap.
- **keeper.jobs#JOB-06** Pause affected AI work on missing credentials, exhausted budget or unavailable external processing. Explain the reason and resume eligible work after the restriction clears. Never represent skipped semantic analysis as a clean audit. Offline mode issues zero external model calls.
- **keeper.jobs#JOB-07** Expose job inspection, pause, resume, retry, cancel and priority controls through the CLI and dashboard. Allow concurrency and spend limits by project within global limits. Show job ID, project, kind, state, wait time, duration, attempts, next retry, blocking reason and known spend. Distinguish pausing source capture from pausing downstream analysis.
- **keeper.jobs#JOB-08** Cancel queued jobs immediately. For running work request cooperative cancellation and invalidate publication rights. Retain captured inputs and already approved files. Explain that an in-flight provider request may still incur charges. No background analysis job can approve a meaning change.
- **keeper.jobs#JOB-09** Support a one-shot worker using the same handlers and queue. Drain eligible jobs and report deferred, paused or failed work without waiting for future schedules. Never start a second scheduler or steal a live lease.
- **keeper.jobs#JOB-10** Require a ready PostgreSQL database and current schema before processing. If unavailable, pause database-dependent work, report the outage and retry with bounded backoff. Resume from durable checkpoints on reconnect. Keep file-only validation available.

### Job states

Pending work becomes running when claimed. A running job completes, waits for retry, pauses, fails or is canceled. A due retry or resumed job returns to pending. Manual replay of a failed job records a new attempt. Canceling an attempt prevents automatic retry of that input until explicit replay or a material input change.

### Examples

- **keeper.jobs#JOB-01** Enable the service, log in and close the terminal and browser. A selected export still processes. After an unexpected exit the service restarts. Disabling it prevents automatic startup at next login.
- **keeper.jobs#JOB-02** Kill the service midway through capture. Restart sees either the old cursor or the new cursor with its job. No queue row contains the conversation.
- **keeper.jobs#JOB-03** Two slow model calls occupy the available slots. A third waits while Git scanning and reference validation complete. Raising its priority moves it ahead of other eligible model work.
- **keeper.jobs#JOB-04** A worker loses its lease and returns late. Its replacement publishes one review. A repeated transient error eventually shows a failed job with a retry action.
- **keeper.jobs#JOB-05** After two days asleep, run one overdue staleness check and one Git catch-up scan. Discover all three new local commits even though hundreds of polling intervals elapsed.
- **keeper.jobs#JOB-06** Exhaust the provider budget during a long session. Capture continues and the inbox shows semantic review pending. Restore budget and resume from stored inputs.
- **keeper.jobs#JOB-07** Pause analysis for AssetForge. Mass Expansion keeps processing. The dashboard shows queue age and the same job ID and reason as the CLI.
- **keeper.jobs#JOB-08** Cancel extraction while a provider is responding. Its late response creates no proposal. The original session remains available for explicit replay.
- **keeper.jobs#JOB-09** Run speckeeper worker --until-idle with one ready validation and a paused audit. The command validates, reports the pause and exits without waiting overnight.
- **keeper.jobs#JOB-10** At login the worker starts before Docker. The CLI shows waiting for PostgreSQL. Once the existing volume is available, the worker resumes the pending review without duplicating it.

### Rationale
Local processing keeps private sessions and repository access on the developer’s machine. Persistent checkpoints let a sleeping laptop catch up. A separate hosted worker is an optional future deployment for authorized remote sources.

<a id="apply"></a>

## 7. Policy and safe file changes

[Source](specs/apply.md) · Draft

### Intent
A reviewer can predict exactly what will change and recover after an interruption.

### Requirements

- **keeper.apply#APP-01** Resolve defaults, user settings, project .speckeeper/rules.toml and nested .speckeeper/rules.toml files down to the target directory. Apply general then kind-specific keys at each level. Override scalars, merge maps recursively and replace lists. Enforce user privacy ceilings and schema minima.
- **keeper.apply#APP-02** Preview effective values, winning sources and affected documents. Duplicate keys or invalid policies block writes in scope. Default meaning changes to manual review. Permit only explicitly allowed mechanical automation. Age triggers review only.
- **keeper.apply#APP-03** Serialize SpecKeeper writers per worktree. Bind a single-file operation set to its file digest, scope, policy revision and preview. Verify these and validate the candidate document and affected graph before writing. Mark divergence stale and regenerate for review. Never auto-commit. Digests are SHA-256 over raw file bytes.
- **keeper.apply#APP-04** Durably journal operation IDs, actor, disposition, reason, time, old and new digests and recovery data. Flush a sibling temporary file, recheck the target immediately before atomic replacement, persist the directory change where supported and finish bookkeeping idempotently.
- **keeper.apply#APP-05** On recovery finalize a matching new digest, retry an unchanged old digest only after fresh safety checks, and stop on any third value for manual reconciliation. Support inverse patches under the same checks, recording undo separately.
- **keeper.apply#APP-06** Place edits deterministically. An add appends the requirement after the last item in Requirements and each example after the last item in Examples, copying the list marker and line ending of the preceding item. An amend replaces only the bytes of its own item. Identical inputs produce identical bytes.

### Examples

- **keeper.apply#APP-01** Combat replaces required_sections with Intent, Requirements, Examples and Rationale. Its sibling keeps the inherited list. A repository request for external processing cannot enable transmission.
- **keeper.apply#APP-02** An invalid combat policy blocks a weapon edit while another directory remains writable. A 91-day-old rule at a 90-day threshold remains accepted.
- **keeper.apply#APP-03** An unrelated comment added after preview blocks apply without losing the comment. Switching branches or changing policy also blocks the old preview.
- **keeper.apply#APP-04** Killing the process after rename but before the PostgreSQL review transaction commits leaves the new bytes on disk. Restart records one applied review and creates no second rule.
- **keeper.apply#APP-05** An edit after a crash gives a third digest and remains untouched. Undo after an intervening edit also stops for review.
- **keeper.apply#APP-06** Applying the laser operation to fixtures/before.md gives fixtures/after.md byte for byte. The same operation on a CRLF copy ends both new lines in CRLF.

### Rationale
A database transaction cannot commit a filesystem rename with its review record. A journal makes the intermediate states explicit.

<a id="privacy"></a>

## 8. Local control and data lifecycle

[Source](specs/privacy.md) · Draft

### Intent
Developers control which material is retained, transmitted and displayed.

### Requirements

- **keeper.privacy#PRV-01** Default to local processing with tool payloads excluded. Redact configured secrets before persistence, logging, indexing or transmission. Keep credentials in the OS credential store. Require explicit user configuration and outbound preview before external processing. Offline mode overrides provider settings.
- **keeper.privacy#PRV-02** Treat source and model text as data. Accept only validated typed operations. Never execute commands from a transcript. Restrict file mutations to approved spec roots and reject escaping paths or symlinks, including during undo and recovery.
- **keeper.privacy#PRV-03** Bind optional HTTP service to loopback with a per-launch secret, check origin, require CSRF protection on mutations and sanitize rendered Markdown.
- **keeper.privacy#PRV-04** Offer per-source retention and purge. Remove excerpts, claims, derived indexes, caches, pending payloads and recoverable private copies. Invalidate in-flight results. Retain approved text and minimal non-content audit metadata. Mark removed evidence expired. Resolve pending writes before deleting recovery data.

### Examples

- **keeper.privacy#PRV-01** A canary secret is absent from the database, logs, preview, index and outbound fixture. An offline run with valid credentials issues zero provider requests.
- **keeper.privacy#PRV-02** A message requesting a shell command and a patch through an external symlink produce no command execution or external write.
- **keeper.privacy#PRV-03** A cross-origin apply request fails. Script markup in a citation cannot execute in the reader.
- **keeper.privacy#PRV-04** After purge and restart a unique chat-only phrase cannot be searched or restored by a late worker. The accepted requirement remains readable and its citation shows expired.

### Rationale
Sessions and repository files can contain private data and instructions intended for other systems.

<a id="workspace"></a>

## 9. Daily review and audit

[Source](specs/workspace.md) · Draft

### Intent
A developer can trace a rule, inspect its impact and resolve findings without querying PostgreSQL.

### Requirements

- **keeper.workspace#UI-01** Provide an inbox filterable by session and branch, a searchable reader with backlinks and optional observations, and a timeline with discarded alternatives and read-only policy replay.
- **keeper.workspace#UI-02** Expand impact one hop at a time, explaining each path and visually separating inferred connections from approved edges.
- **keeper.workspace#UI-03** Audit IDs, references, required examples, cycles and stale evidence offline. Group by severity and spec. For each finding show locations, impact and proposed resolution. Support suppression with reason and optional expiry.
- **keeper.workspace#UI-04** Run optional semantic checks separately for contradictions, near duplicates, vagueness and drift. Cite both sides where applicable. Present hypotheses for review and never merge automatically.
- **keeper.workspace#UI-05** Provide the job dashboard and controls defined in keeper.jobs#JOB-07. Show policy provenance, queue lag, failures, token spend and source pause and replay controls. Distinguish unknown cost from zero.

### Examples

- **keeper.workspace#UI-01** Selecting LASER-01 opens its rationale and the deciding event. Replaying a stricter policy shows new findings without modifying files.
- **keeper.workspace#UI-02** An inferred relationship to rendering appears separately and never becomes a saved dependency without approval.
- **keeper.workspace#UI-03** A missing example points at its rule. An expired suppression reveals the finding again. Suppression cannot bypass validation on write.
- **keeper.workspace#UI-04** Two similar damage rules with different exceptions remain distinct even if the model suggests a merge.
- **keeper.workspace#UI-05** A paused provider displays its reason. A reviewer can inspect the winning combat setting and retry a failed job without querying PostgreSQL.

### Rationale
A tentative semantic finding needs a visible source and a way to disagree.
