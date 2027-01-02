# Self-repairing citations, forgiving rule addresses, slice-end answers and an honest status name

Status: done
Finished: 2027-01-02
Went differently: slice 1 grew to every command that takes a rule's address and to allocation in the write path; CITE-02 leaves spec documents and `.speckeeper/` out of the search; only the build skill needed rewriting in slice 5; slice 4 also prints advice in `speckeeper check` and shows answers on the workspace plan page.
Written: 2027-01-01

## Goal

Take the routine upkeep out of building with SpecKeeper. Citations follow code that only moved, a rule can be named by its ID alone, the end of every slice asks for its decisions and domain model changes, plans that are built say so, and the status that means "a test of that name exists" is called that. Subagents may change rules of their own slice.

## Slices

### 1. Bare and forgiving rule addresses
- Rules: keeper.requirements#ADDR-01, keeper.requirements#ADDR-02, keeper.requirements#ADDR-03, keeper.requirements#ADDR-04
- Files: src/documents/ids.ts, src/documents/set.ts, src/documents/index.ts, src/requirements/actions.ts, src/requirements/mark.ts, src/requirements/load.ts, src/requirements/planning.ts, src/requirements/tag-rules.ts, src/requirements/schema.ts, src/authoring/rules.ts, src/authoring/decisions.ts, src/authoring/domain.ts, src/authoring/advice.ts, src/authoring/schema.ts, src/mcp/tools.ts, src/mcp/authoring.ts, src/mcp/shared.ts, src/cli/implement.ts, test/addresses.test.ts (new)
- Approach: One resolver beside `resolveAddress` takes what was given (`doc#ID` or a bare ID) and returns the rule, the address used and whether it differs from what was given, or the candidates. Every place that takes one rule's address goes through it, and each result that names the rule says which address was taken. Allocation looks at the IDs of every document for the prefix; an ID asked for by name is unaffected. One piece of advice lists the shared IDs. Whole-document addresses keep working as they do.
- Tests: `node --test test/addresses.test.ts test/requirements.test.ts test/mcp.test.ts test/id-reuse.test.ts`
- Depends on: nothing
- Run: subagent

### 2. Citation repair
- Rules: keeper.citations#CITE-01, keeper.citations#CITE-02, keeper.citations#CITE-03, keeper.citations#CITE-04
- Files: src/requirements/repair.ts (new), src/requirements/status.ts, src/requirements/actions.ts, src/requirements/load.ts, src/requirements/index.ts, src/authoring/adopt.ts, src/pipeline/renew.ts, src/cli/check.ts, src/git/index.ts, src/mcp/tools.ts, src/mcp/authoring.ts, test/citation-repair.test.ts (new)
- Approach: `repairCitations(project)` reads every rule's and every domain entry's cited sources, rewrites lines for a quote that moved in its file, and for a quote that is gone looks in the files Git reports as added, changed or renamed between the citation's commit and the working tree, untracked files included; one holder rewrites path and lines, several leave it stale and are named. It writes evidence only, in one run, and returns the repairs. `markImplemented`, adopt, renew (before its model request) and `check --fix` call it and carry its list in their results. Excluded and ignored files are never read (keeper.privacy). The removed change for CITE-04 comes from a diff of the cited path since the citation's commit and is shown by `get_requirement` and `speckeeper requirements <address>` only. src/git/index.ts has uncommitted changes of another session: add functions, touch nothing else there.
- Tests: `node --test test/citation-repair.test.ts test/requirements.test.ts test/renew.test.ts test/adopt.test.ts test/fix.test.ts`
- Depends on: slice 1
- Run: subagent

### 3. Slice-end answers and plan progress
- Rules: keeper.workflow#BUILD-07, keeper.workflow#BUILD-08, keeper.workflow#BUILD-09, keeper.workflow#VIEW-06
- Files: src/plans/load.ts, src/plans/parse.ts, src/plans/answers.ts (new), src/plans/index.ts, src/requirements/actions.ts, src/authoring/advice.ts, src/context/index.ts, src/mcp/tools.ts, src/mcp/authoring.ts, src/cli/plans.ts, src/cli/implement.ts, test/slice-answers.test.ts (new), test/plans.test.ts
- Approach: After a citation is recorded, the plans that are not done are read; for each slice that names the rule and now has no rule unimplemented or stale, the result carries `slice_complete`: plan, slice, what is open, the concepts and transitions that cite code in the files the slice's rules cite (through the context selection that exists), and the slice's rules that mention no concept. The agent tool `answer_slice` and `speckeeper plans <plan> --slice <n> --decisions recorded|none --domain recorded|none` keep the answer in a file under `.speckeeper/` that is committed, written under the project's lock as one run. `list_plans` and the check show a fully cited slice without an answer; the check also advises on a plan that is not done and fully implemented. Per slice `list_plans` gives implemented of total. Nothing refuses.
- Tests: `node --test test/slice-answers.test.ts test/plans.test.ts test/mcp.test.ts`
- Depends on: slice 2
- Run: subagent

### 4. The status name `test-named`
- Rules: keeper.requirements#REQ-11, keeper.requirements#REQ-01, keeper.requirements#REQ-03
- Files: src/requirements/status.ts and every file under src/, src/web/ and test/ that reads or writes the status value `verified`; README.md
- Approach: The status tag becomes `test-named` in what is returned and shown; `verified` given as a filter means the same. Other uses of the word (a verified citation in a model answer, a verified finding) are a different thing and stay. Nothing stored changes: a status is worked out on every read.
- Tests: `npm test` and `npm run typecheck`
- Depends on: slice 3
- Run: subagent

### 5. Skills and playbook
- Rules: keeper.workflow#BUILD-04, keeper.workflow#BUILD-10, keeper.workflow#BUILD-11, keeper.workflow#BUILD-12
- Files: .claude/skills/spec-build/SKILL.md, .claude/skills/spec-plan/SKILL.md, src/guide/playbook.md, test/mcp-authoring.test.ts
- Approach: spec-build: commit each accepted slice unless told otherwise; the slice review ends with `answer_slice` after decisions and the domain model are dealt with; a subagent may reword or add rules of its slice and record decisions, and reports them; a wrong rule is changed, recorded and reported instead of waited on; bare IDs and automatic repair are mentioned where they save a step.
- Tests: `node --test test/mcp-authoring.test.ts test/connect.test.ts`
- Depends on: slice 3 for the names it mentions; written beside slices 1 to 4, shares no file with them
- Run: inline

## Risks
- Repair rewrites evidence without being asked: a quote that is short and common could be found in the wrong place. Same-file repair takes the place `locateQuote` finds today; cross-file repair needs exactly one holder.
- Other sessions have uncommitted changes in this checkout, among them src/git/index.ts and src/server/shared/model.ts.
- Renaming the status value touches about fifty files.

## Out of scope
- Other sessions editing the same checkout (claims on files).
- Running tests to earn a status.

## Rules left out, and why
None.
