# SpecKeeper · Review draft 0.6

**Recommendation** — Build a TypeScript pilot that turns one exported session into one trustworthy Markdown patch. The first demo ends when a reviewer accepts the laser rule, defers autocannon and can reopen the result after a simulated crash.

This draft translates the December 24 proposal into testable requirements. All documents remain drafts. The original proposal stays unchanged.

## One project spec, multiple source files

[Read the complete draft](Project-spec.md) or [review Git tracking](specs/git.md). The combined copy is generated for reading. Edit the source documents under specs/. Start small and split a topic when it changes independently, has different reviewers or needs its own policy. Keep examples beside their rule. Prefer a link over copying a requirement into multiple files.

The proposed second demo has no transcript. Merge a one-tick laser delay into the default branch, inspect the conflict with LASER-01 and mark it as a suspected regression. Repeat with a squash, direct commit and fast-forward. Expect one issue per run and zero automatic Markdown edits.

## Design review

| Keep | Why it matters |
|---|---|
| Independent intent, implementation and verification | A passing test can describe a bug. A decision can precede code. |
| Portable Markdown plus local PostgreSQL | A clone retains the design. Private history stays with its owner. |
| Recorded model responses before live integration | Replay can expose pipeline defects independently of model variability. |

| Gap in the proposal | Proposed resolution for review |
|---|---|
| Lowercase ID grammar conflicts with LASER-01 | Use separate document and statement grammars. Keep replaced rules in History with statement-level edges. |
| A single approval can leave an invalid document | Couple a requirement to its examples. Review unrelated decisions independently. Refresh remaining previews after a write. |
| A real citation can still misrepresent the speaker | Validate actor and exact quoted bytes mechanically. Keep interpretation and meaning changes under human review. |
| A digest check followed by rename leaves a race with outside editors | Serialize app writers, recheck at replacement and retain recovery data. Do not promise protection against an uncooperative editor writing in the final interval. Test concurrent edits on target filesystems before release. |
| Purge can conflict with crash recovery and undo | Resolve outstanding journal entries first. Remove private derived copies. Show when evidence or undo data is unavailable. |
| No measurable pilot bar for extraction quality | Label decisions before evaluation. Report misses and false promotions separately. Set thresholds after pilot data. |

## Language decision

Use strict TypeScript on Node.js for the pilot. The early work centers on JSONL adapters, structured model responses, Markdown edits and a review interface. One language lets the CLI, worker and browser share operation types and validation contracts. The browser can wait until the CLI proves the review loop.

Rust remains attractive if a self-contained native executable is mandatory, or profiling reveals a memory or throughput constraint in large imports. Test distribution on a clean machine early, including PostgreSQL startup and credential storage. A nine-hour session is a workload to measure, not by itself a reason to choose Rust.

Use one package and one CLI with a separate worker process. Keep domain, sources, store, pipeline, models, documents, audit and app modules. Use PostgreSQL, Drizzle ORM and migrations, PostgreSQL full-text search and pg-boss, following AssetForge’s stack. Match the versions in asset-forge today: Node.js 22.12 or later, TypeScript 7, Zod 4, drizzle-orm 0.45, pg 8 and pg-boss 12. pg-boss 12 supplies priority, heartbeats, expiry and a per-call database handle, so the service needs no lease table of its own. Use runtime schemas at every input boundary, including model responses. Parse Markdown with source positions and YAML with duplicate-key detection. Translate JavaScript UTF-16 offsets to UTF-8 byte ranges before patching. Test emoji, combining characters and CRLF. Never round-trip an entire document through a serializer for a local edit.

## Specification map

| Document | What to inspect |
|---|---|
| [Product](specs/product.md) | Promise, boundaries and success measures |
| [Format](specs/format.md) | Stable addresses, validation and history |
| [Capture](specs/capture.md) | Import, segmentation, leases and replay |
| [Review](specs/review.md) | Claim authority, evidence and selective approval |
| [Git](specs/git.md) | Commit history, integration diffs, drift and replay |
| [Background jobs](specs/jobs.md) | Service lifecycle, default schedules, queue recovery and controls |
| [Apply](specs/apply.md) | Policy, patch safety, recovery and undo |
| [Privacy](specs/privacy.md) | Local defaults, untrusted inputs and purge |
| [Workspace](specs/workspace.md) | Reader, timeline, impact, audit and operations |

## Storage decision

Markdown in each repository remains authoritative for approved specifications. PostgreSQL holds capture cursors, redacted events, evidence, review history, proposals, the write journal, search indexes and jobs. Use Drizzle for application tables and migrations. Give pg-boss its own schema in the same database.

Start PostgreSQL locally with Docker Compose and a persistent volume. Run migrations before starting the service. Offline processing requires a running local database. Reading and validating Markdown in a clean clone requires no database. The optional hosted service uses the same stack in a separate SpecKeeper database on RDS, subject to capacity checks.

## Background processing

The pilot uses pg-boss on local PostgreSQL for one-shot CLI runs and a persistent local service. The service continues when the UI closes. By default it scans local Git refs every 30 seconds, reconciles sessions after 15 idle minutes and allows two simultaneous AI jobs across projects. See the [full schedule and acceptance examples](specs/jobs.md).

## First acceptance test

Start the local PostgreSQL service, run migrations and initialize pg-boss before disconnecting from external services. In a temporary repository copy [before.md](fixtures/before.md) to specs/combat/weapons.md. Keep the two fixture snapshots outside specs/ because they represent different versions of one document. Use a recorded extractor with [session.jsonl](fixtures/session.jsonl) and [expected.json](fixtures/expected.json). The fixture provider replays each operation’s op, local_id, event, actor, modality, quote, span, requirement and example. Every other field is an assertion or a scripted review choice. The observations are synthetic test inputs. No test command is executed.

The intended CLI flow is shown below. The worker uses an injected fixture provider in this test.

```sh
speckeeper init .
speckeeper import session.jsonl --branch feature/lasers --yes
speckeeper worker --until-idle
speckeeper review weapons
speckeeper review weapons --approve laser --defer autocannon
speckeeper apply weapons --operation laser
speckeeper audit --offline
```

1. Confirm the preview, or pass --yes in a script. Import twice and restart during extraction. Expect three events and one group with two decisions. Inspect event e3 for each. Show the earlier proposal as displaced and omit the beam inference. No effects question is needed.
2. Approve laser and defer autocannon. Require exact byte equality with [after.md](fixtures/after.md), including the comment. The tick-42 example illustrates the rule. A delayed beam remains an untested scenario.
3. Repeat from the initial snapshot with a manual edit after preview. Apply must stop stale. Repeat with a crash after rename. Restart must finalize exactly once. Repeat with a third digest and require manual reconciliation.
4. Reject a fabricated span, an escaping path and a mismatched branch. Confirm zero provider requests. Validate the resulting clone without a local database.

## Delivery gates

1. **Offline patch** — Pass the first acceptance test with basic validation, a durable queue, manual review, fixed defaults and single-file writes. Test one-shot draining, expired lease recovery and PostgreSQL restart with pending work. Exclude live models, watchers and browser work.
2. **Real sessions** — Add one provider and one export adapter chosen from pilot samples, incremental capture, topic segmentation, edit, split, supersede with History, undo and purge. Exercise nine simulated hours, reversals, parallel branches and a paused provider. Compare to human labels. Verify purge through restart. Add embeddings only if labeled retrieval misses justify them.
3. **Git and background service** — Add Git scanning, opt-in macOS login startup, scheduling and CLI job controls. Verify crash recovery, wake catch-up and the two-job AI limit. Pass the no-transcript demo and the recovery examples in keeper.git.
4. **Daily workspace** — Add `speckeeper serve`, the jobs dashboard, scheduled audits, retention checks, the workspace views, nested policy inspection, semantic audits and a second adapter. Demonstrate sibling isolation, policy attribution and source tracing without SQL.
5. **Rebuild** — Give a fresh agent approved combat specs, interfaces and examples only. Withhold implementation and evaluation tests. Classify each mismatch as missing intent, contradiction, implementation defect or ambiguous test. Return confirmed gaps to review before expanding scope.

Provider, adapter order, retention duration and acceptable review time remain open for the pilot. The Markdown syntax for History and statement-level links must be settled before gate 2. Revisit language choice if installation without a runtime becomes a hard requirement.

## Gate 1 scope

Gate 1 implements only the rules below. Everything else waits for its gate, including all of keeper.git.

| Document | In gate 1 | Deferred |
|---|---|---|
| Format | DOC-01, DOC-02, DOC-05. DOC-03 addressing and ID allocation. | Supersede and History, DOC-04, DOC-06 to DOC-08 |
| Capture | CAP-01 for a completed export, CAP-02, CAP-03, CAP-05, CAP-06. CAP-04 as one segment closed at import. | Tailing, topic segmentation, idle close and reopen |
| Review | REV-02, REV-03, REV-07. REV-01 by exact ID, path and branch. REV-04 from the synthetic observation. REV-05 and REV-06 for add with accept, defer and reject. | Full-text ranking, amend, supersede, link, edit and split |
| Jobs | JOB-02, JOB-04, JOB-09, JOB-10. Offline mode from JOB-06. | JOB-01, JOB-03, JOB-05, JOB-07, JOB-08 |
| Apply | APP-03, APP-04, APP-06. APP-05 recovery. Fixed default policy. | APP-01 and APP-02 policy files, undo |
| Privacy | PRV-01 literal-secret redaction and offline mode, PRV-02 | PRV-03, PRV-04 |
| Workspace | UI-03 for IDs, references and required examples through `speckeeper audit --offline` | Everything else |

Build in this order. Each step ends with a passing test.

1. **Documents** — Parse front matter, sections and list items with byte positions. Validate and run the offline audit. Needs no database. Both fixture snapshots validate. A CRLF and emoji file round-trips unchanged.
2. **Patch** — A pure function from file bytes and one add operation to new bytes. before.md plus the laser operation equals after.md.
3. **Store** — Docker Compose, Drizzle migrations and pg-boss startup. `init` and `import` commit redacted events, cursor and job in one transaction. Importing twice stores three events.
4. **Pipeline** — Fixture provider, span and actor validation, reconciliation and one proposal per logical key. `worker --until-idle` drains and exits.
5. **Review** — List, show, approve, defer and reject by operation ID. Approval binds the preview digest.
6. **Apply** — Per-worktree PostgreSQL advisory lock, journal, temporary file, recheck, rename and recovery.
7. **Acceptance** — One script runs the four numbered checks above against a temporary repository.

Proposed gate 1 defaults, open to change in review:

- Store the project identity in a committed `.speckeeper/project.toml`. Keep worktree and branch associations in PostgreSQL.
- Read secrets to redact as literal strings from user settings. Add patterns in gate 2.
- Trigger crashes in tests with `SPECKEEPER_FAILPOINT` set to during-extraction, after-journal or after-rename. The process exits at that point. Production builds ignore unknown values.
- Run tests against the Compose database in a throwaway schema per run.

## Related proposal

[Shared deployment with AssetForge](deployment.md) covers distribution, separate UIs and optional hosting.
