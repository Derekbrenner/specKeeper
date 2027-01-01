---
name: spec-build
description: Build an approved plan from plans/ slice by slice in a project that uses SpecKeeper, using subagents for large slices, and keep the spec true along the way. Use when the user asks to execute, implement, continue or close a plan, or to build requirements from the SpecKeeper work list.
---

# Building a plan with SpecKeeper

You are the main agent. You hand out slices, review them, and answer for the spec being true when you finish. Subagents build large slices and cite their own rules.

SpecKeeper's MCP tools are named `mcp__speckeeper__<tool>`. If they are deferred, load the ones you need in one ToolSearch call. Never edit anything under `.speckeeper/`.

## Before you start

1. Read the plan. If there is none, or it is not approved, use the `spec-plan` skill first. Where there are no skills, the tool `get_workflow` returns its text.
2. Call `list_domain`, then `check_impact` with the concepts and actors the plan is about: the invariants that must go on holding, the transitions and code involved, and what is already disputed or unbuilt around them. `load_world` is how to read the model into your context: with no argument an outline of all of it, with `focus` the part a slice touches. The `spec-read` skill says how to read the rest: the part a task touches, then single rules.
3. Read its rules live with `list_requirements` or `get_requirement`. The spec wins over the plan. If a rule was changed or built since, adjust the slices and say so.
4. Run `git status` and keep the list. Changes that are not yours belong to the user or to another of their sessions: do not stash, revert, reformat or commit them. When a slice needs a file that has such changes, say so in its brief, keep your edits in hunks of their own and commit only those.
5. Run the tests once, so that you know what failed before you began.
6. Note which rules are stale already: `list_requirements` with status `["stale"]`.
7. Commit only if the user asked for commits. If they did not say, leave the work uncommitted and tell them so at the end.

## Each slice

1. Call `get_context` with the slice's paths and read the rules that already hold there. Its `domain` part names the concepts and transitions touched, and under `invariants` the addresses of the rules that must still hold afterwards; `detail: ["rules"]` adds their text.
2. Write the code and its tests.
3. Run the slice's tests. Go on only when they pass.
4. Call `mark_implemented` for each rule of the slice: the smallest range that shows the behavior, a quote copied exactly from inside it, and the test by name. Do it now, not at the end.
5. Review it, as below.

Cite only what is finished. When half a rule is built, also when the other half is in a later slice, leave it unimplemented and say what is missing.

## Subagents

Use one for each slice the plan marks for a subagent. Do small slices yourself.

Choose each subagent's model by how hard its slice is, where your tool lets you. With Claude, use Fable for a hard slice: one that sets a format, interface or prompt that later slices build on, spans several parts of the system, or leaves design choices open. Use Opus for a slice whose approach is settled and whose files are few, and for a follow-up fix. Say in your report which model built each slice.

All of them work on the same branch in the same checkout, without worktrees. Start two together only when their file lists have nothing in common; otherwise run one after the other. Send those that can run together in one message.

Give each one this brief, filled in. Add what this slice must never touch while it is built and tested: the real remote, live models or services, the user's own settings.

> Build slice N of `plans/<file>.md`. Read that slice, then call `get_context` for its files and read its rules: <addresses>.
> Edit only these files: <list>. Others are working in the same checkout. If you need another file, or see a failure that is not yours, stop and report it instead of fixing it. The same when somebody else changes one of your files while you work.
> Do not commit, stash, reset, switch branches or run a formatter over the whole project.
> Run only your own tests: <command>.
> When they pass, call `mark_implemented` for your rules and no others, with an exact quote and the test's name. If it says the project is locked, another agent is writing: wait a few seconds and try again.
> Do not change the spec: no new, reworded or removed rules and no decisions. If a rule looks wrong or cannot be built as written, leave it unmarked and report why.
> Report: files changed, rules marked, rules not marked and why, tests run with their result, choices worth recording, anything unexpected.

You are notified when a subagent finishes. Do not poll. To see progress in between, call `list_requirements`.

## Review each slice

A citation proves that the quoted text exists, not that the code does what the rule says. "Verified" means that a test of that name exists, not that it passes. So for each slice, your own included:

1. Read the diff. Check that only the slice's files changed.
2. For each rule marked, compare every clause of the rule and its example with the cited code and with what the test asserts. Then look for the case nobody tested, above all where the code deletes, pushes, spends or sends something. For a bug you find, write the test first and see it fail.
3. Check the invariants: read the changed code against every rule under `invariants` that `get_context` returns for the slice's files, and for its concepts with `check_impact`. Ask `get_context` for `detail: ["rules"]` to get their text. A broken invariant is a bug to fix, also when it is not one of the slice's rules.
4. When the slice changed a concept's state, an actor or a transition, update the domain model with `record_domain`, pointing to the rules by address in the documents that own them. It needs nobody's approval.
5. Run the slice's tests yourself. After a group that ran in parallel, run the whole suite once.
6. Correct a wrong citation by calling `mark_implemented` again. If the rule is not met at all, get it fixed; if it stays unmet, clear the mark with `speckeeper implement <address> --clear`.
7. List the stale rules again and compare with those you noted at the start. For each new one, read the code. If it still does what the rule says, cite it again. If it does not, that is a bug or a question for the user, never a citation to patch. An observed rule cannot be cited again with `mark_implemented`: list it for the user, or run `speckeeper renew` where the project has it.
8. If the user asked for commits, commit the slice's code together with its spec and evidence files. When other people's changes stay behind in the checkout, first check that what is staged passes the type checks and the slice's tests without them.

## When a rule turns out wrong

Stop the slices it affects; the others can go on. Tell the user what the rule says, what you found and what you suggest, and wait for the answer. Confirmed rules are their decisions.

Once they agree, change the spec before the code: edit the sentence in the spec file and call `adopt_edits`. The rule is then unimplemented again and is cited like any other. Record the reason with `record_decisions` when it would otherwise be lost.

## Close the plan

1. Run the whole test suite and the type checks.
2. `list_requirements`, all pages: none of the plan's rules is unimplemented, and none is newly stale.
3. `record_decisions` for choices that someone would otherwise have to rediscover. Take out open questions the user has answered.
4. `check_spec`, and fix its errors and what it advises about the domain model: a stale citation, an unreachable state, a pointer to a reworded rule.
5. In the plan, set `Status: done` and add a `Finished: <date>` line below it. Add one line on anything that went differently. Do not edit it after that.
6. Tell the user what was built, what the tests showed, what is not done, and what waits for them: disputes, observed rules to confirm, open questions.

If a planned rule is still open, the plan is not done. Leave its status, name the rule and say what is missing. When the user decides to leave the rule for later, move it to "Rules left out" with the reason, and the plan can be closed.
