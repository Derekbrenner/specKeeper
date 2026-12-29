# SpecKeeper · Complete project specification

**Draft 0.8 · Read-only preview.** All ten source documents are drafts. No requirements have been approved. Follow the source links to edit.

## Contents

1. [SpecKeeper](#product)
2. [Portable design records](#format)
3. [Documenting code and writing specs](#document)
4. [Keeping specs current from commits](#git)
5. [Attention and status](#review)
6. [Workspace for seeing and reviewing](#workspace)
7. [Safe file changes](#apply)
8. [Local control and outbound data](#privacy)
9. [Sessions as supporting evidence](#capture)
10. [Background service and job scheduling](#jobs)

<a id="product"></a>

## 1. SpecKeeper

[Source](specs/product.md) · Draft

### Intent
Keep a project's specification true to its code. The model does the writing. The developer decides only what the model cannot. A future engineer or agent can tell, for every rule, whether it records observed behavior or a human decision.

### Requirements
- **keeper.product#LOCAL-01** Support one developer through a local browser workspace and a CLI over the same files. The workspace is the main place to see activity and review. The core flows need no database, hook or network access beyond the configured model provider.
- **keeper.product#TRUST-01** Label every rule as observed, confirmed or disputed and keep its source. The model may write and rewrite observed rules without review. Only a human act creates or changes a confirmed rule. An observed rule describes behavior and never counts as intent.
- **keeper.product#ENTRY-01** Offer three independent starting points. Document an existing codebase. Write a new spec by hand or with any agent. Keep specs current from commits.
- **keeper.product#GIT-01** Treat commits as the primary evidence of change. Treat session transcripts as optional supporting evidence attached to commits. A session alone never adds a rule.
- **keeper.product#FLOW-01** Never block the developer. Install no hooks, require no approvals and make no commits. Write changes to the working tree for review with ordinary Git tools. Ask for attention only for disputes and a short confirmation list.
- **keeper.product#REVIEW-01** Let the developer choose how much to review. In exceptions mode, the default, only disputes and a short confirmation list ask for attention. In full review mode every observed rule waits in the inbox, and a fully reviewed spec has none left.
- **keeper.product#SEE-01** Record every run and show what it read, what it changed and what it cost. No change to a spec file is ever unattributed.
- **keeper.product#READ-01** Serve specs to coding agents. Given paths or a query, return the applicable rules with their labels.
- **keeper.product#BOOK-01** Present one coherent project specification from one or more source documents. Support both a small single-file project and a growing feature hierarchy.
- **keeper.product#VALUE-01** Measure the share of generated rules a human later rewrites or deletes, disputes per 100 commits and the share judged real, behavior changes missed in a labeled sample, minutes of attention per week and provider cost per commit. Report counts and denominators.

### Boundaries
Exclude remote collaboration, prompt orchestration, a login-time background service and a database from the first three gates. Exclude automated project regeneration. Use the rebuild exercise as an evaluation only.

### Rationale
Code shows what a program does. It cannot show which behavior was chosen and which is an accident. Labels keep that difference visible while letting the model do most of the writing. Review effort is the scarce resource, so it is spent only where code and a human decision disagree.

<a id="format"></a>

## 2. Portable design records

[Source](specs/format.md) · Draft

### Intent
A developer or agent can read the current design, and how far to trust each rule, from the project files alone.

### Requirements

- **keeper.format#DOC-01** Read UTF-8 Markdown under specs/ with YAML front matter. Require integer schema 1, project-unique id matching `^[a-z][a-z0-9_.-]*$`, nonblank title, kind (product, behavior, architecture, implementation, decision) and status (draft, accepted, superseded, retired). Allow an optional `paths` list of globs naming the code the document covers. Preserve IDs across moves.
- **keeper.format#DOC-02** Write each rule as a list item under Requirements that starts with a unique local ID matching `^[A-Z][A-Z0-9_-]*$` in brackets. Allow one marker in braces after the ID: `{observed}`, `{disputed}`, `{superseded ID}` or `{retired}`. A rule with no marker is confirmed. Write examples as list items under Examples that start with the same ID and carry no marker. Parse headings and list items outside code blocks.
- **keeper.format#DOC-03** Address a rule as doc#ID. Allocate a new ID as its prefix plus the next number above every active or archived ID with that prefix, zero-padded to at least two digits. An observed rule keeps its ID when its text is rewritten. When a confirmed rule changes meaning, move it and its examples to History with `{superseded NEW}` and add the new rule under a fresh ID. Move a removed rule to History with `{retired}`. In History, the item with the marker is the rule and unmarked items with the same ID are its examples. Never reuse an archived ID.
- **keeper.format#DOC-04** An accepted document requires a nonempty Intent and at least one example for every confirmed rule. A missing example on an observed rule is a note. An orphan example is an error.
- **keeper.format#DOC-05** Resolve document-level links with depends_on, refines and related_to. Require resolved targets for accepted files. Reject cycles within refines, report dependency cycles for review and allow mutual related_to.
- **keeper.format#DOC-06** Keep malformed files in place with path and line diagnostics and never write to them. Open unknown schema versions and unknown markers read-only. Validate without a database, Git, network or model. Preserve unknown fields, custom sections, comments and all bytes outside an edited span.
- **keeper.format#DOC-07** Keep provenance in committed `.speckeeper/evidence/<document id>.json`, keyed by local ID. Record origin (document, sync, session or hand), commit, source paths with line ranges, test names, time, model and a digest of the rule text as written. Record dispute details beside the rule. A rule with no entry is valid and treated as hand-written. Markdown is authoritative when the two disagree.
- **keeper.format#DOC-08** Treat an observed rule whose text no longer matches its recorded digest as edited by hand. Report it, never rewrite it and remove its marker on request.
- **keeper.format#DOC-09** Allow one source file initially. Split by independently changing behavior. Keep each rule, its examples and its rationale in one owning document. Link to shared rules by ID.
- **keeper.format#DOC-10** Generate a read-only project view outside specs/ from a consistent snapshot. Put product intent first, then group by path in stable order. Include a contents list, source links, qualified IDs and labels. Never index the generated copy as a source.
- **keeper.format#DOC-11** Record a rejected rule in the evidence file with digests of its text and cited source lines. Never propose it again while those lines are unchanged.

### Examples

- **keeper.format#DOC-01** Moving weapons.md to combat/ retains combat.weapons. A second file with that ID reports both paths and blocks writes to either.
- **keeper.format#DOC-02** `- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired.` is observed. Deleting `{observed}` makes it confirmed. A fenced snippet containing the same line is ignored.
- **keeper.format#DOC-03** Replacing confirmed firing-tick damage with next-tick damage leaves LASER-01 in History as `{superseded LASER-02}`. With LASER-01 archived, the next laser rule is LASER-02.
- **keeper.format#DOC-04** An accepted document with a confirmed LASER-01 and no LASER-01 example fails. The same document with LASER-01 observed passes with a note.
- **keeper.format#DOC-05** A link to a missing document blocks acceptance. Two documents that refine each other fail validation.
- **keeper.format#DOC-06** A clone containing schema 2 beside a valid schema 1 file reports the unsupported version and still reads the valid file. Editing the valid rule preserves its surrounding CRLF bytes.
- **keeper.format#DOC-07** The evidence entry for LASER-01 names the commit, src/combat/weapons.ts lines 14 to 17 and the test “laser damages on the firing tick”. Deleting the evidence file leaves the document valid.
- **keeper.format#DOC-08** A developer rewords an observed rule and leaves the marker. The next sync leaves the wording alone and status reports one hand-edited rule.
- **keeper.format#DOC-09** Weapon timing and beam rendering can change independently. Keep firing-tick damage in combat.weapons and link to it from rendering.effects.
- **keeper.format#DOC-10** A reader searches the combined view for combat.weapons#LASER-01 and follows its source link. Regenerating unchanged inputs produces identical output.
- **keeper.format#DOC-11** AUTOCANNON-01 is rejected. A rerun of document omits it. After the autocannon code changes, the behavior may be proposed again under a new ID.

### Rationale
Stable addresses let an agent find a rule after a file move. An inline marker travels with the rule wherever the text is read, so nobody mistakes observed behavior for a decision. Provenance stays in a side file to keep the Markdown readable.

<a id="document"></a>

## 3. Documenting code and writing specs

[Source](specs/document.md) · Draft

### Intent
A developer gets a useful first specification of existing code in one command, or writes a new one in any editor, without learning a workflow.

### Requirements

- **keeper.document#NEW-01** `speckeeper init` creates `.speckeeper/project.toml` with a project ID, spec root and exclusions, and adds `.speckeeper/local/` to .gitignore. It works in a Git repository, an empty directory or a folder without Git.
- **keeper.document#NEW-02** `speckeeper document [paths]` surveys tracked files under the given paths after exclusions. It proposes feature documents with path globs. Before any file is sent, show the documents, file counts and estimated cost and wait for confirmation or `--yes`.
- **keeper.document#NEW-03** Ask the model for observable behavior only, never implementation narration or invented rationale. Each rule carries evidence as a path, line range and a quote found inside that range. Name covering tests where they exist and draw the example from one when possible. Default to at most 12 rules per document per run.
- **keeper.document#NEW-04** Verify every evidence reference mechanically against the analyzed commit. Drop a rule whose path, range or quote fails and report it. Write surviving rules as observed in a draft document with its evidence file.
- **keeper.document#NEW-05** Make reruns idempotent. Match proposed rules to existing ones. Add only new behavior. Never change a confirmed or hand-edited rule and never duplicate a rule.
- **keeper.document#NEW-06** End each run with at most ten rules worth confirming, each with a reason. Rank untested rules, public interfaces and rules the model flags as likely decisions first.
- **keeper.document#NEW-07** Treat hand-written Markdown as first class. `speckeeper new <id>` scaffolds a document. `speckeeper check` validates without a model. `speckeeper check --fix` allocates IDs for items tagged with a bare prefix such as `[LASER]`, and repairs evidence that no longer matches the Markdown.
- **keeper.document#NEW-08** `speckeeper confirm <address>` removes the observed marker from one rule, several rules or a whole document. Deleting the marker by hand is equivalent.
- **keeper.document#NEW-09** `speckeeper context <paths or query>` prints the rules covering those paths or matching the text, with labels and addresses, for an agent to read. It calls no model.
- **keeper.document#NEW-10** `speckeeper reject <address>` removes an observed rule and its examples and records the rejection. It refuses a confirmed rule.

### Examples

- **keeper.document#NEW-01** In a folder without Git, init succeeds and later commands report the revision as unknown.
- **keeper.document#NEW-02** `speckeeper document src/combat` lists one proposed document, two files and an estimated cost, then waits.
- **keeper.document#NEW-03** The LASER-01 rule cites src/combat/weapons.ts lines 14 to 17, quotes `target.health -= LASER_DAMAGE;` and names the test “laser damages on the firing tick”. No Rationale section is written.
- **keeper.document#NEW-04** Replaying fixtures/document/response.json gives fixtures/document/expected.md byte for byte. Replaying response-fabricated.json gives the same file and reports the BEAM rule as dropped.
- **keeper.document#NEW-05** Running document a second time changes no bytes. After LASER-01 is confirmed, a rerun leaves it confirmed.
- **keeper.document#NEW-06** LASER-01 leads the list with the reason that damage timing is a gameplay decision the code cannot justify.
- **keeper.document#NEW-07** A developer adds `- [SHIELD] Shields absorb damage before health.` and an example. `check --fix` rewrites both tags to SHIELD-01 and the rule is confirmed.
- **keeper.document#NEW-08** `speckeeper confirm combat.weapons#LASER-01` gives fixtures/document/expected-confirmed.md byte for byte.
- **keeper.document#NEW-09** `speckeeper context src/combat/weapons.ts` prints three rules, one marked confirmed and two observed, with zero provider requests.
- **keeper.document#NEW-10** `speckeeper reject combat.weapons#AUTOCANNON-01` removes two lines. Rejecting confirmed LASER-01 fails with an explanation.

### Rationale
The first run decides whether the tool gets a second one. It has to produce something worth reading without asking for review. Mechanical evidence checks remove the worst model failure, a confident rule about code that does not exist.

<a id="git"></a>

## 4. Keeping specs current from commits

[Source](specs/git.md) · Draft

### Intent
Specs follow the code as it lands. The developer hears about a change only when it contradicts something a human decided.

### Requirements

- **keeper.git#GIT-01** `speckeeper sync` analyzes the checked-out branch from its last synced commit to HEAD, reading committed trees only. The first run records HEAD as the baseline and analyzes nothing. Offer `--from <commit>` for backfill. Never fetch, switch branches, install hooks or commit.
- **keeper.git#GIT-02** Decide findings from the net diff across the range. Use individual commits for attribution and message hints only. A merge, squash, rebase or fast-forward that produces the same trees gives the same findings.
- **keeper.git#GIT-03** Select candidate rules from documents whose `paths` match changed files and from rule addresses named in commit messages or code comments. Report changed paths that no document covers and offer to document them. Skip spec-only changes and excluded paths.
- **keeper.git#GIT-04** Ask the model to report, per candidate rule, behavior unchanged, changed or removed, and any new behavior, each with evidence verified as in keeper.document#NEW-04. The model never chooses a label or edits a confirmed rule.
- **keeper.git#GIT-05** Apply outcomes deterministically. Rewrite a changed observed rule and its example in place under the same ID. Retire a removed observed rule to History. Add new behavior as an observed rule. Mark a changed or removed confirmed rule `{disputed}`, leave its text untouched and record the commit, path, hunk, before and after behavior and proposed replacement.
- **keeper.git#GIT-06** `speckeeper resolve <address>` settles a dispute one of three ways. `--regression` keeps the rule, lists it as a known regression and clears the marker when a later sync finds the behavior restored. `--intended` supersedes the rule with the proposed or edited text as a new confirmed rule. `--dismiss <reason>` removes the marker and suppresses the same finding for the same change.
- **keeper.git#GIT-07** Keep the last synced commit per branch in `.speckeeper/local/`. Advance it only after all writes succeed. When the checkpoint is not an ancestor of HEAD, report a gap and require `--from` or `--baseline`.
- **keeper.git#GIT-08** Report binary files, over-budget ranges and provider failures as not analyzed, never as clean. Show estimated cost before a large range and wait for confirmation or `--yes`.
- **keeper.git#GIT-09** A commit, a commit message or a changed test alone never changes a confirmed rule.

### Examples

- **keeper.git#GIT-01** On first run in the fixture repository, sync records HEAD and writes nothing. While the working tree has uncommitted code, sync ignores it.
- **keeper.git#GIT-02** A branch delays laser damage and then restores it before merging. Sync after the merge reports no laser finding. A squash with the same final tree gives the same result.
- **keeper.git#GIT-03** A commit touching src/render/beam.ts, covered by no document, appears under uncovered paths with the command to document it.
- **keeper.git#GIT-04** Replaying fixtures/drift/response.json after applying change.patch yields one changed finding for LASER-01 with verified evidence on lines 14 to 17.
- **keeper.git#GIT-05** With LASER-01 observed, sync gives fixtures/drift/expected-observed.md and raises no dispute. With LASER-01 confirmed, sync gives fixtures/drift/expected-disputed.md and leaves the rule text unchanged.
- **keeper.git#GIT-06** `resolve combat.weapons#LASER-01 --intended` gives fixtures/drift/expected-intended.md. Choosing `--regression` leaves the file as it was and status shows one known regression.
- **keeper.git#GIT-07** After a force-push replaces the synced commit, sync reports a gap instead of a clean result.
- **keeper.git#GIT-08** With the provider unreachable, sync exits with the range marked not analyzed and the checkpoint unchanged.
- **keeper.git#GIT-09** The fixture patch edits the laser test to expect the delay. LASER-01 stays confirmed and disputed until a human resolves it.

### Rationale
The net diff shows what landed. Commit history only shows how it got there. Neither can say whether an unexpected behavior is correct, so that question goes to a human, and only that question.

<a id="review"></a>

## 5. Attention and status

[Source](specs/review.md) · Draft

### Intent
The developer sees everything that needs a decision on one screen and reviews everything else as an ordinary diff.

### Requirements

- **keeper.review#REV-01** `speckeeper status` shows disputes first, then known regressions, then rules worth confirming, then counts by label per document, hand-edited rules, uncovered paths and the last synced commit. It calls no model.
- **keeper.review#REV-02** Show each dispute with the rule, before and after behavior, commit, path, hunk, proposed replacement and the three resolve commands.
- **keeper.review#REV-03** Never prompt about observed rules. Their additions, rewrites and retirements appear only in the run summary and the working-tree diff.
- **keeper.review#REV-04** End every writing command with a summary of files written, rules added, rewritten and retired, disputes raised and evidence rejected. `--dry-run` prints the diff and writes nothing.
- **keeper.review#REV-05** Keep intent, behavior and verification separate wherever rules are shown. A confirmed rule is intent. An observed rule is behavior at a named commit. A test name is a pointer and never a claim that the test passes.
- **keeper.review#REV-06** Offer `--json` on every command. Exit nonzero for validation errors and failed runs. Disputes exit zero unless `--strict` is given.
- **keeper.review#REV-07** Write a record of every run to `.speckeeper/local/runs/` with its command, trigger, times, commit range, model, tokens, cost, summary, diff and outcome. `speckeeper runs` lists them. The workspace activity view reads the same records.
- **keeper.review#REV-08** Read the review mode, exceptions or all, from project.toml. In all mode, status counts every observed rule as awaiting review and `--strict` fails while any remain.

### Examples

- **keeper.review#REV-01** After the fixture drift, status lists one dispute on LASER-01 above two observed rules and reports zero provider requests.
- **keeper.review#REV-02** The LASER-01 dispute shows firing-tick damage before, next-tick damage after, the hunk in src/combat/weapons.ts and the proposed LASER-02 text.
- **keeper.review#REV-03** With every rule observed, the same drift produces no dispute and no prompt. `git diff` shows one rewritten rule and one rewritten example.
- **keeper.review#REV-04** `speckeeper sync --dry-run` prints the same diff and leaves the working tree and checkpoint unchanged.
- **keeper.review#REV-05** `speckeeper context` prints LASER-01 as confirmed intent and AUTOCANNON-01 as observed at its commit. Neither line says a test passed.
- **keeper.review#REV-06** A CI step runs `speckeeper check --json` and fails on an orphan example. `speckeeper status --strict` fails while LASER-01 is disputed.
- **keeper.review#REV-07** After the fixture document run, `speckeeper runs` shows one run with three rules added and its diff. Purge removes the record and leaves the spec intact.
- **keeper.review#REV-08** With review mode all, status reports three rules awaiting review. After confirming all three, `status --strict` exits zero.

### Rationale
An inbox that grows with every commit gets ignored. Limiting attention to contradictions keeps the list short enough to clear, and Git already provides a good review surface for the rest.

<a id="workspace"></a>

## 6. Workspace for seeing and reviewing

[Source](specs/workspace.md) · Draft

### Intent
A developer can see what the tool is doing, what it changed and what is waiting for a decision, and can review as little or as much of the spec as they choose, without reading files or terminal output.

### Requirements

- **keeper.workspace#UI-01** `speckeeper serve` opens a local browser workspace over the same files the CLI uses, with no database. Every action in the workspace is also a CLI command and goes through the same validation and safe write. Refresh the view when files change on disk.
- **keeper.workspace#UI-02** Provide an inbox of items awaiting a decision: disputes, known regressions, rules worth confirming and hand-edited rules. In full review mode also list every observed rule. Show counts and filter by document, label and run.
- **keeper.workspace#UI-03** Show each item with its rule text, label, examples, the cited source lines read from the cited commit, covering tests and the run that produced it. Show a rewrite as before and after text. Show a dispute with its hunk and proposed replacement.
- **keeper.workspace#UI-04** Offer confirm, edit then confirm, reject and the three dispute resolutions on each item. Offer bulk confirm for a selection or a whole document. Provide keyboard shortcuts for next, confirm and reject.
- **keeper.workspace#UI-05** Provide an activity view of every run with command, trigger (manual or automatic), start time, duration, commit range, model, token count and cost, files written, rules added, rewritten and retired, disputes raised, evidence rejected and errors. Distinguish unknown cost from zero. Open a run to see the exact diff it wrote.
- **keeper.workspace#UI-06** Show a running job live with its current step and progress, and allow cancel. A cancelled run writes nothing further and is recorded as cancelled.
- **keeper.workspace#UI-07** Provide a reader that browses the spec by document with labels visibly distinct, searches rule text and IDs, and opens any rule to its evidence and the runs that touched it. Show per-document and project totals of confirmed, observed and disputed rules and list uncovered paths.
- **keeper.workspace#UI-08** Let the developer start document and sync from the workspace, with the same outbound preview and cost estimate as the CLI before anything is sent.
- **keeper.workspace#UI-09** Offer opt-in automatic sync while the workspace is running. Poll HEAD, run sync when it moves and record the run as automatic. Respect a daily spend limit and a pause control. Never commit.

### Examples

- **keeper.workspace#UI-01** Confirming LASER-01 in the browser produces fixtures/document/expected-confirmed.md byte for byte, the same as the CLI. Editing weapons.md in an editor updates the open page.
- **keeper.workspace#UI-02** After the fixture document run, the inbox shows LASER-01 under worth confirming. Switching the project to full review mode lists all three observed rules.
- **keeper.workspace#UI-03** Opening LASER-01 shows lines 14 to 17 of src/combat/weapons.ts with the quoted line highlighted and the test name beside it.
- **keeper.workspace#UI-04** Selecting the three weapon rules and pressing bulk confirm removes three markers in one write. Rejecting AUTOCANNON-01 removes it and a rerun of document does not bring it back.
- **keeper.workspace#UI-05** The activity view lists the document run with three rules added and one evidence rejection for the fabricated response. A replayed run shows cost as unknown, not zero.
- **keeper.workspace#UI-06** Cancelling a document run across four documents after the second leaves two documents written and the run marked cancelled.
- **keeper.workspace#UI-07** The reader shows combat.weapons with one confirmed and two observed rules. Searching LASER-01 opens the rule and lists the run that added it.
- **keeper.workspace#UI-08** Starting document from the workspace shows two files and an estimated cost and sends nothing until approved.
- **keeper.workspace#UI-09** With automatic sync on, committing the fixture patch produces an automatic run and one dispute in the inbox within a polling interval. With the daily limit reached, the run is recorded as paused with the reason.

### Rationale
Trust comes from seeing the work. A developer who can watch a run, open the lines behind a rule and approve with one key will review more than one who has to read diffs in a terminal. The workspace reads the same files as the CLI so that neither can drift from the other.

<a id="apply"></a>

## 7. Safe file changes

[Source](specs/apply.md) · Draft

### Intent
A developer can always see what the tool changed and undo it with Git.

### Requirements

- **keeper.apply#APP-01** Write only under the spec root and `.speckeeper/`. Reject paths or symlinks that escape them. Never stage, commit or touch source code.
- **keeper.apply#APP-02** Edit by local span and place edits deterministically. An add appends the rule after the last item in Requirements and each example after the last item in Examples, copying the list marker and line ending of the preceding item. A rewrite replaces only the bytes of its own item. A move to History creates the section at the end of the document when absent. Identical inputs produce identical bytes.
- **keeper.apply#APP-03** Validate the candidate document before writing. Write a sibling temporary file and rename it over the target. Reread the target immediately before the rename. If it changed, reapply the edit to the new bytes or skip the file and report it.
- **keeper.apply#APP-04** Rely on Git for undo. Skip a spec file that has uncommitted changes and report it, unless `--allow-dirty` is given. Continue with other files. Without Git, show the diff and require confirmation or `--yes`.
- **keeper.apply#APP-05** Allow one writing command per project through a lock file in `.speckeeper/local/`. Recover a lock whose process no longer exists.
- **keeper.apply#APP-06** Write the Markdown before its evidence file. After an interruption, `speckeeper check` reports evidence that no longer matches and `--fix` repairs it from the Markdown.

### Examples

- **keeper.apply#APP-01** A model response naming `specs/../src/main.ts` as its target is rejected and nothing is written.
- **keeper.apply#APP-02** Adding confirmed rule LASER-01 to fixtures/patch/before.md gives fixtures/patch/after.md byte for byte, including the hand-written comment. The same edit on a CRLF copy ends both new lines in CRLF.
- **keeper.apply#APP-03** An editor saves the file between read and rename. The tool reapplies its edit to the saved bytes and loses neither change.
- **keeper.apply#APP-04** With uncommitted edits in weapons.md, sync skips that file, updates the others and names the skipped file. `git checkout specs` restores every file the run changed.
- **keeper.apply#APP-05** A second sync started during the first exits at once with the holder's process ID.
- **keeper.apply#APP-06** Killing the process after the Markdown rename leaves a new rule without evidence. `check --fix` records it as hand origin and reports the repair.

### Rationale
Every spec file lives in a repository, so Git already provides history, diff and undo. A separate journal would duplicate that and add recovery states to test.

<a id="privacy"></a>

## 8. Local control and outbound data

[Source](specs/privacy.md) · Draft

### Intent
Developers control which material leaves the machine and which is committed.

### Requirements

- **keeper.privacy#PRV-01** Apply .gitignore and project exclusions before reading any file. Redact configured literal secrets and patterns before transmission, logging or caching. Read provider credentials from the environment or OS credential store and never from project files.
- **keeper.privacy#PRV-02** Before the first provider request in a run, show which files or hunks will be sent. `--offline` issues zero provider requests. The check, status, confirm, resolve and context commands never call a model.
- **keeper.privacy#PRV-03** Treat code, commit messages, session text and model output as data. Accept only validated typed operations. Never execute anything they contain.
- **keeper.privacy#PRV-04** Keep session text, secrets and absolute local paths out of committed files. Keep caches, checkpoints and imported sessions in `.speckeeper/local/`. `speckeeper purge` deletes that directory's contents and leaves specs and evidence intact.
- **keeper.privacy#PRV-05** Bind the workspace server to loopback with a per-launch secret. Check origin, require CSRF protection on every mutation and sanitize rendered Markdown and source excerpts.

### Examples

- **keeper.privacy#PRV-01** A canary secret in an analyzed file is absent from the outbound request, the log and the cache. A file matched by .gitignore is never read.
- **keeper.privacy#PRV-02** `speckeeper document --offline` with valid credentials issues zero requests and explains why it stopped.
- **keeper.privacy#PRV-03** A code comment telling the reader to run a shell command and a response targeting a path through an external symlink produce no execution and no write.
- **keeper.privacy#PRV-04** After a session import, the committed evidence file holds an event ID and byte offsets and no chat text. After purge, the confirmed rule remains and its citation shows as unavailable.
- **keeper.privacy#PRV-05** A cross-origin confirm request fails. Script markup in a rule or a cited source line cannot execute in the reader.

### Rationale
Source files and sessions can contain private data and instructions intended for other systems. Committed files travel to every clone, so they hold only what the developer would publish with the code.

<a id="capture"></a>

## 9. Sessions as supporting evidence

[Source](specs/capture.md) · Draft

### Intent
A coding session explains why a commit changed behavior and records decisions the developer stated out loud, without adding noise.

### Requirements

- **keeper.capture#CAP-01** `speckeeper session <export>` imports explicitly. Normalize JSONL records with session_id, event_id, nonnegative integer sequence, actor (user, assistant, tool), text and optional timestamp and revision. Order by sequence, deduplicate by session_id and event_id and store locally only.
- **keeper.capture#CAP-02** Match a session to commits by branch, time window and files touched, or by an explicit `--commit`. Show the match and its basis. A session with no matching commit produces nothing.
- **keeper.capture#CAP-03** Limit output to two things. Promote an observed rule to confirmed when a user event explicitly states that decision. Propose a rationale line for a rule the matched commit changed.
- **keeper.capture#CAP-04** Cite each use by event ID and half-open UTF-8 byte offsets into the stored redacted text. Verify the quoted bytes and that the actor is the user. Assistant text, silence and tool output confirm nothing. A later reversal in the same session cancels the earlier statement.
- **keeper.capture#CAP-05** Raise no questions and write no rules from chat alone. When a session statement conflicts with a confirmed rule, attach it as context to a dispute on the same rule if one exists and otherwise ignore it.

### Examples

- **keeper.capture#CAP-01** Importing fixtures/session/session.jsonl twice stores three events.
- **keeper.capture#CAP-02** The session matches the commit that added src/combat. The same export run against an unrelated repository reports no match and writes nothing.
- **keeper.capture#CAP-03** Starting from fixtures/document/expected.md, event e3 confirms LASER-01 and AUTOCANNON-01 and gives fixtures/session/expected.md. HIT-01 stays observed.
- **keeper.capture#CAP-04** The laser citation is e3 bytes 22 to 74. The projectile proposal in e1 is cancelled by e3. The assistant's beam statement in e2 is ignored. A quote taken from e2 and attributed to the user fails verification.
- **keeper.capture#CAP-05** A session that discusses shields, with no shield code committed, changes no file.

### Rationale
Most of a session is exploration. The commit shows what survived it. The session is worth reading only for the two things a diff cannot hold, the reason and the explicit decision.

<a id="jobs"></a>

## 10. Background service and job scheduling

[Source](specs/later/jobs.md) · Draft

> Deferred to gate 4. Written for the draft 0.6 inbox and PostgreSQL design. Revise against the trust-label design before building.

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
