# Plans, citation renewal, upkeep and test checks

Status: approved
Written: 2026-12-29

## Goal

An agent can go from a request to agreed rules, a plan and finished code with the spec true all along, and a person can follow a plan in the workspace. After that, SpecKeeper keeps itself current without being asked: stale citations are renewed, changes that reach the main branch are audited, and tests that no longer match their rule are noticed.

## Slices

### 1. The planning and building skills
- Rules: keeper.workflow#SKILL-01, keeper.workflow#DRAFT-01, keeper.workflow#DRAFT-02, keeper.workflow#DRAFT-03, keeper.workflow#BUILD-01, keeper.workflow#BUILD-02, keeper.workflow#BUILD-03, keeper.workflow#BUILD-04, keeper.workflow#BUILD-05, keeper.workflow#BUILD-06
- Files: .claude/skills/spec-plan/SKILL.md, .claude/skills/spec-build/SKILL.md, .speckeeper/project.toml, src/project/config.ts, test/project.test.ts
- Approach: two skill files. `plans/**` joins the default exclusions, so new projects get it, and this project's own list.
- Tests: node --test test/project.test.ts
- Depends on: nothing
- Run: inline

### 2. Citation renewal
- Rules: keeper.citations#RENEW-01, keeper.citations#RENEW-02, keeper.citations#RENEW-03, keeper.citations#RENEW-04, keeper.citations#RENEW-05, keeper.citations#RENEW-06
- Files: src/model/renew.ts, src/pipeline/renew.ts, src/cli/renew.ts, src/cli/main.ts, test/renew.test.ts
- Approach: a recorded run with one request per batch of rules, shaped like `extract`: find stale rules without a model, preview, approve, send, check each quote, write evidence only. The model is `sonnet` unless `--model` is given.
- Tests: node --test test/renew.test.ts, with recorded answers and no live model
- Depends on: nothing
- Run: inline, can run beside slice 3

### 3. Plans in the workspace
- Rules: keeper.workflow#VIEW-01, keeper.workflow#VIEW-02, keeper.workflow#VIEW-03, keeper.workflow#VIEW-04, keeper.workflow#VIEW-05
- Files: src/plans/, src/cli/plans.ts, src/mcp/tools.ts, src/server/plans.ts, src/server/app.ts, src/server/shared/api.ts, src/server/shared/model.ts, src/web/src/plans/, src/web/src/App.tsx, src/web/src/router.ts, test/plans.test.ts, test/server/plans.test.ts, test/web/router.test.ts
- Approach: one reader that turns a plan file into status, date, slices and rule addresses, and joins them with the requirements model. The command, the agent tool and the page all show what it returns.
- Tests: node --test test/plans.test.ts test/server/plans.test.ts test/web/router.test.ts
- Depends on: nothing
- Run: subagent, can run beside slice 2

### 4. The skills ship with SpecKeeper
- Rules: keeper.workflow#SKILL-02
- Files: src/guide/, src/cli/guide.ts, src/mcp/authoring.ts, .claude/skills/, test/mcp-authoring.test.ts
- Approach: one text per skill, served by the command line and the agent tools as the documentation playbook is. The files in .claude/skills/ stay the source or become copies that a test holds equal.
- Tests: node --test test/mcp-authoring.test.ts
- Depends on: slice 1, slice 3
- Run: inline, once the skills have been used on slices 5 and 6

### 5. Upkeep as a command
- Rules: keeper.upkeep#UPKEEP-01, keeper.upkeep#UPKEEP-02, keeper.upkeep#UPKEEP-03, keeper.upkeep#UPKEEP-04, keeper.upkeep#UPKEEP-05, keeper.upkeep#UPKEEP-06, keeper.upkeep#UPKEEP-07, keeper.upkeep#UPKEEP-08, keeper.upkeep#UPKEEP-10, keeper.citations#RENEW-07, keeper.product#LOCAL-01, keeper.product#FLOW-01, keeper.apply#APP-01, keeper.git#GIT-01
- Files: src/upkeep/, src/git/, src/pipeline/sync.ts, src/cli/upkeep.ts, test/upkeep.test.ts
- Approach: fetch, make a worktree, run sync and then renewal in it, commit, push, clean up. Tests use a local bare repository as the remote.
- Tests: node --test test/upkeep.test.ts test/sync.test.ts
- Depends on: slice 2
- Run: subagent, can run beside slices 7 and 8

### 6. Upkeep in the workspace, and rechecks as part of it
- Rules: keeper.upkeep#UPKEEP-09, keeper.workspace#UI-09, keeper.checks#CHECK-06
- Files: src/server/automatic.ts, src/server/shared/model.ts, src/web/src/sync/, test/server/
- Approach: consent, the daily limit and the pause extend what automatic sync has. Automatic sync leaves the followed branch to upkeep. Upkeep rechecks the pairs its range affected.
- Tests: node --test test/server/sync.test.ts and a new test/server/upkeep.test.ts
- Depends on: slice 5, slice 7
- Run: subagent

### 7. Checks that a test still matches its rule
- Rules: keeper.checks#CHECK-01, keeper.checks#CHECK-02, keeper.checks#CHECK-03, keeper.checks#CHECK-04, keeper.checks#CHECK-05, keeper.checks#CHECK-07
- Files: src/checks/, src/model/recheck.ts, src/evidence/, src/cli/recheck.ts, src/server/inbox.ts, src/server/shared/, src/web/src/pages/Inbox.tsx, src/web/src/components/, test/checks.test.ts, test/server/inbox.test.ts
- Approach: a record per rule and test in the committed evidence, compared without a model. The request is shaped like renewal.
- Tests: node --test test/checks.test.ts
- Depends on: slice 2
- Run: subagent, can run beside slice 5

### 8. Older rules that may already be built
- Rules: keeper.apply#APP-04, keeper.format#DOC-09, keeper.privacy#PRV-06, keeper.requirements#REQ-07, keeper.review#REV-04, keeper.review#REV-07, keeper.workspace#UI-01, keeper.workspace#UI-03
- Files: none expected; tests where one is missing
- Approach: read the code for each, cite what is there and report what is not. A gap becomes a slice of its own.
- Tests: the tests each rule ends up citing
- Depends on: nothing
- Run: subagent

## Risks

- Upkeep pushes to a shared branch. It is built and tested against throwaway repositories, and turned on for a real one only by the owner.
- Renewal could bless code that no longer does what the rule says. The quote is checked mechanically, the judgement is the model's, and a doubtful answer leaves the rule stale.
- Slices are built side by side in one checkout. Only the main agent edits src/cli/main.ts, where commands are registered.

## Out of scope

- Running agents from the workspace, or editing plans there.
- Hosted automation. Upkeep runs on the developer's machine first.

## Rules left out, and why

- keeper.product#VALUE-01: measuring the value is an open question in keeper.decisions and needs its own plan.
- keeper.implementation#JOB-01: observed and stale. It says that `describe` ignores the project's model setting, and the code now uses that setting, so the rule is wrong rather than its citation. Left for sync or the owner.
