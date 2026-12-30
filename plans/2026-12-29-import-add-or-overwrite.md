# Import over an existing specification: add to it, or overwrite it

Status: draft
Written: 2026-12-29

## Goal

A project that already has a specification can be imported again in two ways. Adding, the default, keeps every rule, writes what is missing and lets the closing audit improve what is observed. Overwriting removes the whole specification after a warning and a yes of its own, imports from nothing, and can be undone with one command even where there is no Git.

It comes from godot, whose specification is an old extraction by folder, and from promoting the ws1 import into web_space by hand on 2026-12-29.

## Slices

### 1. Overwrite on the command line, with its warning and undo
- Rules: keeper.document#NEW-22, keeper.document#NEW-23, keeper.document#NEW-24, keeper.document#NEW-25
- Files: src/pipeline/overwrite.ts (new), src/pipeline/document.ts, src/pipeline/index.ts, src/cli/document.ts, src/cli/main.ts, src/runs/schema.ts, test/overwrite.test.ts (new), test/document.test.ts, test/cli.test.ts
- Approach: `overwrite` is an option of `documentProject`, allowed only with mapped features and refused with `--dry-run` writing anything. The preview carries what would be removed: documents, rules, how many are confirmed or disputed, how many files a person edited since SpecKeeper wrote them. The command line asks its own question after the cost; `--overwrite --yes` answers both, and `--overwrite` without a terminal and without `--yes` stops. On yes, under the project's lock and before any request: every file under the spec root and `.speckeeper/evidence/` is copied into one file, `.speckeeper/local/overwrite-undo.json`, written whole as the audit's copy is, then the files are removed together with `own-writes.json` and `own-rules.json` entries for them, and the import goes on with an empty document set. Rejection records go with the evidence files, so nothing is suppressed. `speckeeper document --undo` restores from that copy: refused as a whole when any spec file there now is not what SpecKeeper last wrote, otherwise the new files are removed, the old ones put back with their own-write records, and the copy deleted. It is separate from `audit-undo.json`; an undo of the overwrite also drops the audit's copy, since the files it describes are gone. The functions of `audit-undo.ts` that copy and restore files are reused, not duplicated; move what both need into `overwrite.ts` or a shared module only if the signatures do not fit as they are.
- Tests: node --test test/overwrite.test.ts test/document.test.ts test/cli.test.ts, with recorded answers and no live model: counts in the warning, no leaves all bytes, a failed import is undone byte for byte, undo is refused after a hand edit, a rejected rule is proposed again after an overwrite and not after an adding import
- Depends on: nothing
- Run: subagent

### 2. What an adding import reports
- Rules: keeper.document#NEW-26
- Files: src/pipeline/document.ts, src/cli/document.ts, test/document.test.ts
- Approach: the result already holds added and matched rules per document and the closing audit's record. Add one summary to the report and the run record: added, corrected by the audit (merged, reworded, moved, removed, each counted), and left as they were, which is the rules in force before the run minus those the audit touched. Shown only when the project had rules before the run.
- Tests: node --test test/document.test.ts
- Depends on: slice 1, because both edit the report in src/pipeline/document.ts and src/cli/document.ts
- Run: inline

### 3. The import page
- Rules: keeper.workspace#UI-17
- Files: src/server/start.ts, src/server/runs.ts, src/server/shared/model.ts, src/server/shared/api.ts, src/web/src/pages/Start.tsx, src/web/src/pages/Activity.tsx, test/server/projects.test.ts, test/web/start-paths.test.ts
- Approach: `StartRunRequest` for document gains `overwrite`, and the preview the server returns carries the removal counts of slice 1. The page shows the two choices only when the project has rules, adding chosen at first. Choosing to overwrite opens a dialog with the counts and a button of its own; only that button sends the request with `overwrite: true`. The run page of an overwriting import offers the undo while the copy exists, as the audit's does.
- Tests: node --test "test/server/*.test.ts" "test/web/*.test.ts", and a look at the page in a browser on a copy of godot
- Depends on: slice 1
- Run: subagent

## Risks

- An overwrite removes confirmed rules. The warning counts them, and undo restores them, but only until somebody edits a spec file by hand or the copy is replaced by a later overwrite.
- The undo copy holds the whole old specification in one local file. For web_space that is well under a megabyte; a very large specification makes a large file under `.speckeeper/local/`.
- The closing audit keeps its own undo copy. Undoing the audit after an overwrite must leave the overwrite's copy usable, and the tests cover that order.
- The first live overwrite runs on a copy of godot, not on godot.

## Out of scope

- Expiring or listing rejection records short of an overwrite: recorded as the open question "Rejection records as cruft".
- Overwriting without mapped features, and overwriting part of a specification.
- Promoting a specification from one project folder into another, as was done by hand for web_space.

## Rules left out, and why

- keeper.document#NEW-16, keeper.workspace#UI-14, keeper.workspace#UI-15, keeper.workspace#UI-16: on the work list for import and audit, and belong to plans/2026-12-29-feature-import-and-audit.md.
- keeper.apply#APP-04, keeper.format#DOC-09, keeper.privacy#PRV-06, keeper.product#VALUE-01, keeper.review#REV-04, keeper.review#REV-07, keeper.workspace#UI-01, keeper.workspace#UI-03: older rules without citations, not part of this change.
