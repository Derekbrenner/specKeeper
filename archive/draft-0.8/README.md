# SpecKeeper · Implementation draft 0.8

**Recommendation** — Build a local workspace and CLI that document an existing repository, label every rule by how far to trust it and flag the next commit that contradicts a human decision. The first demo ends when the tool writes a spec for the weapons fixture, the run and its changes are visible in the browser, one rule is confirmed there, and a commit that delays laser damage raises exactly one dispute in the inbox.

This draft replaces the inbox design of draft 0.6, which is kept unchanged in [archive/draft-0.6](../draft-0.6/README.md). All documents remain drafts.

## How it works

The model writes the spec. A person decides only where code and a human decision disagree.

| Label | Written as | Who can change it |
|---|---|---|
| Observed | `- [LASER-01] {observed} text` | The model, on any run, with no review |
| Confirmed | `- [LASER-01] text` | A person only. Hand-written text is confirmed, and so is a requirement an agent adds at the person's request, which is recorded as agent-entered. |
| Disputed | `- [LASER-01] {disputed} text` | Raised when code contradicts a confirmed rule. A person resolves it. |

An observed rule describes what the code does. It never counts as intent. When code drifts from an observed rule the rule is rewritten. When code drifts from a confirmed rule the developer is asked whether the change is intended or a regression.

## Three ways in

- **Existing codebase** — `speckeeper document src/combat` reads code and tests, writes observed rules with evidence and lists up to ten worth confirming.
- **New spec** — Write Markdown in any editor or with any agent. `speckeeper check` validates it. Hand-written rules are confirmed.
- **Ongoing work** — `speckeeper sync` reads commits since the last run, rewrites observed rules and raises disputes on confirmed ones.

## Workspace

`speckeeper serve` opens the workspace in a browser. It is the main surface, built in gate 1 beside the CLI, and reads the same files.

- **Reader** — The spec by document with labels visibly distinct, search, and each rule's cited source lines and history. Build this first.
- **Inbox** — Disputes, known regressions, rules worth confirming and hand-edited rules. Confirm, edit, reject or resolve each one, singly or in bulk.
- **Activity** — Every run with its trigger, commit range, model, cost and the exact diff it wrote. Running jobs show live progress and can be cancelled.
- **Review mode** — Exceptions only by default. Switch a project to full review and every observed rule waits in the inbox until a person confirms or rejects it.

Sessions are optional supporting evidence. A session attached to a commit can supply a rationale or confirm a rule the developer stated explicitly. A session alone changes nothing.

## Commands

```sh
speckeeper init                      # create .speckeeper/project.toml
speckeeper document [paths]          # write observed rules from code
speckeeper new <id>                  # scaffold a hand-written document
speckeeper check [--fix]             # validate offline, allocate IDs
speckeeper status                    # disputes, rules worth confirming, counts
speckeeper serve                     # open the browser workspace
speckeeper runs                      # what each run changed
speckeeper confirm <address>         # observed to confirmed
speckeeper reject <address>          # remove an observed rule for good
speckeeper sync [--from <commit>]    # update specs from commits
speckeeper resolve <address> --regression | --intended | --dismiss <reason>
speckeeper context <paths or query>  # rules for an agent to read
speckeeper session <export>          # gate 3
speckeeper review [exceptions|all]   # show or set how much waits for review
speckeeper requirements              # every rule with its implementation status
speckeeper add <document> --text <rule> --example <text>   # a confirmed, unimplemented rule
speckeeper implement <address> --code <path>:<from>-<to> --quote <text>   # cite the code that implements a rule
speckeeper plans [<name>]            # the plans in plans/ and how far their rules are built
speckeeper renew [<address>]          # renew stale citations with Sonnet, where the code still does what the rule says
speckeeper tag <targets> <key>=<value>   # tag rules or documents; alone, list the tags in use
speckeeper copy --to <folder>        # carry the requirements into a new project
speckeeper book                      # print every document as one read-only text
speckeeper projects                  # list the tracked projects
speckeeper mcp                       # serve requirements to a coding agent (MCP, stdio)
speckeeper purge                     # delete run records and other local files
```

Every command accepts `--json` except `mcp`, whose standard output is its protocol. Writing commands accept `--dry-run` and `--yes`. Of these commands, only document, sync and session call a model. `speckeeper help` lists every command, including ones still being built that the specification does not cover yet.

## Design decisions

| Decision | Why |
|---|---|
| Labels on every rule | The model can write freely while readers still know what a human decided. |
| Commits before sessions | A commit is what survived. Most of a session is exploration. |
| Review as much as you choose | Exceptions by default, everything in full review mode. The inbox holds decisions, never a backlog the tool invented. |
| Every change is attributed | Each run is recorded with its diff, so the workspace can show what changed a rule and why. |
| Git is the undo | Changes land in the working tree. No journal or undo system to build. |
| Mechanical evidence checks | Every rule cites a path, line range and quote that must exist. Fabricated rules are dropped. |
| The model reports, code decides | The model says what changed. Fixed rules choose rewrite, retire or dispute. |
| Recorded model responses in tests | Replay exposes pipeline defects independently of model variability. |
| No database until gate 4 | State is Markdown, a committed evidence file and a local checkpoint. |

## Language and stack

Use strict TypeScript on Node.js 22.18 or later with Zod 4 for every input boundary, including model responses. One package, one CLI. Keep modules for documents, edits, git, model, pipeline, runs, cli, server and web. Build the workspace with React, Vite, Tailwind and Fastify, matching AssetForge, and share the Zod types between server and browser. The server is a thin layer over the same functions the CLI calls. Parse Markdown with source positions and YAML with duplicate-key detection. Translate JavaScript UTF-16 offsets to UTF-8 byte ranges before editing. Test emoji, combining characters and CRLF. Never round-trip a whole document through a serializer for a local edit.

Put the model behind one interface with a live provider and a replay provider. Request structured output and validate it against the same Zod schema the fixtures use. Rust remains an option if a self-contained executable becomes mandatory.

## Storage

| Where | What | Committed |
|---|---|---|
| specs/ | Rules, examples, rationale and labels | Yes |
| .speckeeper/project.toml | Project ID, spec root, exclusions | Yes |
| .speckeeper/evidence/ | Provenance per rule | Yes |
| .speckeeper/local/ | Run records, checkpoints, lock, cache, imported sessions | No |

## Specification map

| Document | What to inspect |
|---|---|
| [Product](../../specs/product.md) | Promise, trust labels, boundaries and measures |
| [Format](../../specs/format.md) | Markers, addresses, History and evidence files |
| [Document](../../specs/document.md) | Documenting code, hand authoring, confirm and context |
| [Git](../../specs/git.md) | Sync, drift outcomes, disputes and resolution |
| [Review](../../specs/review.md) | Status, run records, review mode and what asks for attention |
| [Workspace](../../specs/workspace.md) | Reader, inbox, activity, bulk review and automatic sync |
| [Apply](../../specs/apply.md) | Edit placement, safe writes and Git as undo |
| [Privacy](../../specs/privacy.md) | Exclusions, outbound preview and committed data |
| [Sessions](../../specs/capture.md) | Gate 3. Matching sessions to commits. |
| [Requirements](../../specs/requirements.md) | Implementation status, adding requirements, origin, tags and copy |
| [Agents](../../specs/agents.md) | The MCP server: its tools, the choice of project and what no tool can do |
| [Decisions](../../specs/decisions.md) | The choices that shaped the build, with reasons, and the open questions |
| [Implementation](../../specs/implementation.md) | Today's exact values: model flags, ports, file locations, protocol revisions |
| [Background jobs](../../later/jobs.md) | Gate 4. Login-time service and queue. Written for the 0.6 design. Revise before building. Kept outside specs/ so it is not read as a live document. |

[Read the complete draft](../../Project-spec.md). The combined copy is generated for reading. Edit the source documents under specs/.

## Acceptance tests

Both tests use the replay provider and the files described in [fixtures](../../fixtures/README.md). Expect zero provider requests.

**Gate 1, document.** Copy fixtures/repo into a temporary Git repository and commit it.

1. Run `init`, then `document src/combat --yes`. Require specs/combat/weapons.md to equal document/expected.md byte for byte. Require an evidence file with three entries, no commit and no change outside specs/ and .speckeeper/.
2. Run `check` and `status`. Expect no errors, three observed rules and LASER-01 first in the confirmation list.
3. Run `document` again. Expect no changed bytes. Replay response-fabricated.json from a clean copy. Expect the same file and one dropped rule.
4. Run `confirm combat.weapons#LASER-01`. Require document/expected-confirmed.md. Run `context src/combat/weapons.ts`. Expect three rules with labels.
5. Add a hand-written `[SHIELD]` rule and example. `check --fix` allocates SHIELD-01. Validate the result in a clone with no `.speckeeper/local/`.
6. Start `serve` on a fresh copy after step 1. The inbox response matches `status --json`. The activity response lists the document run with its diff. A confirm request for LASER-01 gives document/expected-confirmed.md. Bulk confirm removes all three markers. Rejecting AUTOCANNON-01 survives a rerun of document. A cross-origin request fails.
7. Open the workspace in a browser and confirm LASER-01 with the keyboard. Check that the cited lines 14 to 17 are shown.

**Gate 2, drift.** Commit the specs from gate 1, run `sync` once to set the baseline, then apply and commit drift/change.patch.

1. With LASER-01 observed, `sync` gives drift/expected-observed.md and no dispute.
2. With LASER-01 confirmed, `sync` gives drift/expected-disputed.md. `status` shows one dispute with the hunk and the proposed text.
3. `resolve --intended` gives drift/expected-intended.md. From the disputed state again, `resolve --regression` changes no rule text and status shows one known regression.
4. Repeat step 2 as a merge, a squash and a fast-forward. Expect the same dispute each time.
5. With `serve` running and automatic sync on, commit the patch. Expect an automatic run in activity and the dispute in the inbox. Resolve it from the browser.
6. Force-push over the synced commit. Expect a reported gap. Make the provider fail. Expect the range marked not analyzed and the checkpoint unchanged.

## Delivery gates

1. **Document, see and review** — Pass the gate 1 test, including the workspace reader, inbox and activity. Then run `document` with a live model on one real repository and hand-label the output. Adjust the prompt before continuing if fewer than half the rules are worth keeping.
2. **Commit drift** — Pass the gate 2 test, including dispute resolution and automatic sync in the workspace. Run `sync` on real history for two weeks and record disputes raised, disputes judged real and changes missed.
3. **Sessions** — Add `session` with one export adapter. Pass the session fixture. Measure whether confirmed rules and rationale justify the import step.
4. **Background service** — Add a login-time service so sync runs with the workspace closed, and a queue if runs need to survive restarts. Revisit the [0.6 job spec](../../later/jobs.md) and the [deployment proposal](../../deployment.md). Add a database only here.
5. **Rebuild** — Give a fresh agent the combat specs, interfaces and examples only. Classify each mismatch as missing intent, contradiction, implementation defect or ambiguous test.

## Gate 1 build order

Each step ends with a passing test. Steps 1 to 6 need no model.

1. **Documents** — Parse front matter, sections, list items and markers with byte positions. Implement `check`. Every fixture Markdown file validates. A CRLF and emoji file round-trips unchanged.
2. **Edits** — Pure functions from file bytes and one operation to new bytes: add, rewrite, set marker, move to History. patch/before.md plus LASER-01 equals patch/after.md.
3. **Reader** — `serve` with the read-only reader: documents, labels, search and per-document counts. Needs only step 1. Develop against this project's own specs/ and fixtures/document/expected.md.
4. **Project and evidence** — `init`, the evidence file, digests, safe write and lock. `check --fix` allocates IDs and repairs evidence. The reader gains cited source lines.
5. **Review commands and inbox** — `status`, `confirm`, `reject`, `context` and `new` in the CLI. The workspace inbox with confirm, edit, reject and bulk confirm.
6. **Runs and activity** — Run records, `runs` and the activity view. Develop against a hand-made run record.
7. **Model** — Provider interface, replay provider, response schema and evidence verification.
8. **Document** — Survey, plan, per-document request, matching for reruns and the confirmation list. Add start, live progress and cancel to the workspace.
9. **Acceptance** — One script runs the gate 1 test. Then the live run on a real repository, reviewed in the workspace.

## Open decisions

- **Provider.** Decided during the build: headless Claude Code (`claude -p`) on the developer's own subscription, default model opus, not the Anthropic API. See [Decisions](../../specs/decisions.md), which also lists the questions still open.
- **How much code to send per document.** Start with tests and exported interfaces first, then implementation up to a token budget. Tune on the first real repository.
- **Rule granularity.** Twelve rules per document per run is a guess to keep noise down.
- **Session export format.** Choose from real samples at gate 3.
