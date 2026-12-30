# Import by feature, and an audit that puts the spec in order

Status: done
Finished: 2026-12-29
Written: 2026-12-29

Went differently: slice 4 was built last, after slice 5, and an import's read coverage is kept in the run record (src/runs/schema.ts, src/runs/run.ts), which the slice's file list did not name.

## Goal

An import produces a correctly structured specification: one document per feature a user would name, one product document, one implementation document for exact values, and the decisions, with all chosen source read. An audit, started from the workspace or the command line and run without questions after its cost is approved, reads the whole specification at once and corrects overlap, misplaced rules, rules about nothing in the product, and contradictions.

It comes from the web_space import of 2026-12-29: 36 documents by folder, 381 rules, 27 documents at exactly 12 rules, about a third of `src` left out for size.

## Slices

### 1. Import by feature
- Rules: keeper.document#NEW-03, keeper.document#NEW-11, keeper.document#NEW-12, keeper.document#NEW-13, keeper.document#NEW-14, keeper.document#NEW-15, keeper.document#NEW-18
- Files: src/model/pick.ts, src/model/prompts.ts, src/model/schema.ts, src/pipeline/pick.ts, src/pipeline/plan.ts, src/pipeline/document.ts, src/pipeline/paths.ts, src/cli/document.ts, src/guide/playbook.md, test/pick.test.ts, test/document.test.ts, fixtures/document/
- Approach: the pick answer becomes a list of features (name, one-line scope, folder numbers, reason) plus what was left out. Code checks it: a folder is in one feature at most, unknown numbers are dropped, chosen folders are never silently lost. README headings are redacted like any outbound text. `planDocuments` takes the map and gives one planned document per feature with several globs; without a map it plans by folder as today. Batches keep a test with the code it tests and split a text file larger than the budget by lines, with true line numbers so that citations still verify; the binary and hard size guards of `readSources` stay. Each request carries the feature list and the document kinds. A rule carries its level, and rules of level implementation go to the one implementation document. The playbook gets the same guidance on what to leave out and on overlap.
- Tests: node --test test/pick.test.ts test/document.test.ts, with recorded answers and no live model
- Depends on: nothing
- Run: subagent, can run beside slice 2

### 2. The audit
- Rules: keeper.audit#AUDIT-01, keeper.audit#AUDIT-02, keeper.audit#AUDIT-03, keeper.audit#AUDIT-04, keeper.audit#AUDIT-05, keeper.audit#AUDIT-06, keeper.audit#AUDIT-07, keeper.audit#AUDIT-08, keeper.audit#AUDIT-09, keeper.audit#AUDIT-10, keeper.audit#AUDIT-11, keeper.audit#AUDIT-12, keeper.audit#AUDIT-13
- Files: src/model/audit.ts, src/pipeline/audit.ts, src/pipeline/audit-plan.ts, src/pipeline/audit-undo.ts, src/cli/audit.ts, src/cli/main.ts, src/model/index.ts, src/pipeline/index.ts, src/runs/schema.ts, test/audit.test.ts
- Approach: a recorded run shaped like renewal: preview, approve, send, check, write. The model has no tools, as everywhere else. It answers with typed operations (merge, move, remove, correct, combine documents, question, suggestion). A pure planner checks them against the loaded spec and turns them into document changes. All corrections go through `applyChanges`; those that span files are written together or not at all. Every document emptied by the audit names the document that takes over its paths and its rejection records, so that neither sync coverage nor the memory of removed rules is lost. Files are clean for the audit when SpecKeeper itself last wrote them. The copy for undo is kept under `.speckeeper/local/` and compared by digest.
- Tests: node --test test/audit.test.ts, with recorded answers and no live model
- Depends on: nothing
- Run: subagent, can run beside slice 1

### 3. The product document, the decisions and the closing audit
- Rules: keeper.document#NEW-17, keeper.document#NEW-19
- Files: src/model/overview.ts, src/pipeline/document.ts, src/cli/document.ts, src/pipeline/index.ts, test/document.test.ts
- Approach: one request after the features, given the README, the feature list and the rules written, answers with the product document's prose and the decisions, written through the same functions the agent tools use. An existing product document is not rewritten. Then the audit runs under the import's lock and approval.
- Tests: node --test test/document.test.ts test/audit.test.ts
- Depends on: slice 1, slice 2
- Run: subagent

### 4. The workspace
- Rules: keeper.document#NEW-16, keeper.workspace#UI-14, keeper.workspace#UI-15, keeper.workspace#UI-16
- Files: src/server/start.ts, src/server/runs.ts, src/server/shared/api.ts, src/server/shared/model.ts, src/web/src/pages/Start.tsx, src/web/src/pages/Activity.tsx, src/web/src/reader/Overview.tsx, src/web/src/runs/, src/cli/document.ts, src/pipeline/document.ts, test/server/, test/web/
- Approach: the audit is one more command of `API.startRun`, with the approval every run has. The corrections travel in the run record, so the page needs no second source. Undo is a mutation of its own.
- Tests: node --test "test/server/*.test.ts" "test/web/*.test.ts", and a look at both pages in a browser
- Depends on: slice 3
- Run: subagent

### 5. Read everything first, then write few rules
- Rules: keeper.document#NEW-03, keeper.document#NEW-14, keeper.document#NEW-15, keeper.document#NEW-20, keeper.document#NEW-21, keeper.audit#AUDIT-14
- Files: src/model/findings.ts, src/model/prompts.ts, src/model/schema.ts, src/model/verify.ts, src/model/index.ts, src/pipeline/document.ts, src/pipeline/plan.ts, src/pipeline/index.ts, src/cli/document.ts, src/guide/playbook.md, test/document.test.ts, test/model.test.ts, test/pick.test.ts; the audit's part: src/model/audit.ts, test/audit.test.ts
- Approach: added after the first trial import, which gave 120 rules for one feature. Requests over a feature's files answer with findings; one request per feature turns them into its document, and one at the end turns all values into the implementation document. Tuned against bomberman, whose spec was written before its code: import a copy without the spec and compare.
- Tests: node --test test/document.test.ts test/model.test.ts test/pick.test.ts test/audit.test.ts
- Depends on: slice 3; slice 4 comes after it
- Run: subagent, the audit's part inline

## Risks

- A merge can lose a fact. Sources are united mechanically, lost values are named in the report, and undo restores everything.
- web_space's specs were never committed, so Git cannot undo an audit there. The first live audit runs on a copy.
- A feature map is a model's judgement. The developer sees it and can change it before anything is read.
- Reading everything costs more than the last import did. The estimate is shown before anything is sent.

## Out of scope

- Suggesting an audit from free checks, and running one in upkeep.
- Changing web_space itself.

## Rules left out, and why

- keeper.apply#APP-04, keeper.format#DOC-09, keeper.privacy#PRV-06, keeper.product#VALUE-01, keeper.review#REV-04, keeper.review#REV-07, keeper.workspace#UI-01, keeper.workspace#UI-03: older rules without citations that belong to the plan of plans, renewal and upkeep, not to this change.
