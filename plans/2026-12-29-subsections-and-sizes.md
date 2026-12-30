# Sub-sections in Requirements, and size readouts

Status: draft
Written: 2026-12-29

## Goal

A document's Requirements can be divided into sub-sections, each with a short description above its rules, so that rules nest and context that spans several rules has a place. The reader, the writers, the agent tools and the import all understand them. The size of a specification is shown broken down into rules, examples, prose, decisions and the rest, with totals, so that two import runs can be compared by numbers.

## Slices

### 1. Sizes
- Rules: keeper.format#SIZE-01, keeper.workspace#UI-19
- Files: src/documents/sizes.ts (new), src/documents/index.ts, src/cli/status.ts, src/server/shared/model.ts, src/server/snapshot.ts, src/web/src/reader/Overview.tsx, src/web/src/reader/DocumentView.tsx, test/sizes.test.ts (new), test/server/, test/web/
- Approach: one pure function over a loaded document gives characters per part from the spans the parser already has: rule text, example text, prose (Intent, other sections and, after slice 2, sub-section prose), the entries of a decisions document, and the remainder (front matter, headings, IDs, markers). Tokens are characters divided by a constant and always labelled as estimates. `status` prints one line per document and a total, and the same under `--json`; the snapshot carries the figures so the reader needs no second source.
- Tests: node --test test/sizes.test.ts, then the server and web tests for the two pages
- Depends on: nothing
- Run: inline

### 2. Sub-sections in the format
- Rules: keeper.format#DOC-14, keeper.format#DOC-15
- Files: src/documents/document.ts, src/documents/book.ts, src/edits/draft.ts, src/edits/operations.ts, src/edits/apply.ts, test/documents.test.ts, test/edits.test.ts, fixtures/
- Approach: the parser already reads rules under level 3 headings and ignores the headings. It now records them: a section gets its sub-sections (name, heading span, prose span, content end), and each item the sub-section it stands in. Insertion gets a place: a named sub-section's content end, else after the last rule with the same prefix, else the section's end. Removing the last rule of a sub-section leaves heading and prose. Examples and History stay flat. The book shifts the headings one level as it does today.
- Tests: node --test test/documents.test.ts test/edits.test.ts, with byte-for-byte fixtures for add, reword, move and remove inside sub-sections
- Depends on: nothing; shares no file with slice 1 except that slice 1's prose figure gains sub-section prose once this lands
- Run: subagent, can run beside slice 1

### 3. Reader and agent tools
- Rules: keeper.workspace#UI-18, keeper.authoring#BATCH-05, keeper.authoring#PROSE-04
- Files: src/server/shared/model.ts, src/server/snapshot.ts, src/web/src/reader/DocumentView.tsx, src/web/src/reader/Sidebar.tsx, src/authoring/rules.ts, src/authoring/documents.ts, src/authoring/schema.ts, src/cli/add.ts, src/cli/mcp.ts, src/guide/playbook.md, test/mcp-authoring.test.ts, test/server/, test/web/
- Approach: a rule in the snapshot names its sub-section, and the document lists its sub-sections with their prose as rich text. The reader renders rules under those headings in file order. `add_requirements` and `speckeeper add` take an optional sub-section, with a description used only when it is created. `write_document` sets a sub-section's description. The playbook gets one sentence on when to use sub-sections; it is two words under its length limit, so something else has to go.
- Tests: node --test test/mcp-authoring.test.ts "test/server/*.test.ts" "test/web/*.test.ts", and a look at a nested document in a browser
- Depends on: slice 2, and slice 1 for the shared snapshot files
- Run: subagent

### 4. The import writes sub-sections
- Rules: keeper.document#NEW-27
- Files: src/model/schema.ts, src/model/findings.ts, src/model/verify.ts, src/pipeline/document.ts, src/model/audit.ts, src/pipeline/audit-plan.ts, test/document.test.ts, test/model.test.ts, test/audit.test.ts
- Approach: the writing answer gains an optional list of groups (name, description) and each rule may name one. Code checks them: a group no rule names is dropped, a description is one or two sentences and may state no number that no finding of its rules has, as rules are checked today. The audit is told that sub-sections exist and that a merged or moved rule lands by DOC-15. Measured on the bomberman and web_space traces: rule count and rule tokens must not rise, and the prose figure from slice 1 says what the descriptions cost.
- Tests: node --test test/document.test.ts test/model.test.ts test/audit.test.ts, then a replay of the writing step on both traces
- Depends on: slice 2; slice 1 for the measurement
- Run: subagent

## Risks

- Descriptions are prose without citations. They can go stale when the code changes, and sync does not look at them. The rule says a description states no requirement of its own; nothing enforces that beyond the number check.
- A model that may write groups may write more: the description is one more place for detail to creep back. Slice 4 is measured against the traces for that reason.
- Files that already use level 3 headings inside Requirements start to show them as sub-sections. That is the intended reading, but it changes what the reader shows for them.
- The token figure is an estimate from characters. It is good for comparing runs, not for billing.

## Out of scope

- A separate details section written by the import: decided against on 2026-12-29.
- Sub-sections inside Examples or History, and nesting deeper than one level.
- Keeping descriptions true on sync.
- Tuning the implementation document, which is now the heaviest part of an import.

## Rules left out, and why

- The other unimplemented rules on the work list belong to the import-and-audit plan of the same date and to older plans, not to this change.
