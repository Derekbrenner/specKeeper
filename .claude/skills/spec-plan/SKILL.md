---
name: spec-plan
description: Turn a request into agreed SpecKeeper requirements and a written plan in plans/, ready for spec-build. Use when the user wants to spec, scope or plan a feature or change in a project that uses SpecKeeper, or asks how to build what is on the work list. Writes no code.
---

# Planning a change with SpecKeeper

Three things, each with one job:

- **The spec** says what must be true. It is always current.
- **The work list** (`list_requirements`) says what is left to build. SpecKeeper works it out.
- **A plan** says how and in what order. It is a dated snapshot and nobody maintains it afterwards.

You write the first and the third. You write no product code.

SpecKeeper's MCP tools are named `mcp__speckeeper__<tool>`. If they are deferred, load the ones you need in one ToolSearch call. When working on a project other than the session's folder, pass `project` in every call. Never edit anything under `.speckeeper/`.

## 1. Read what is there

- `list_domain` first: the concepts, actors and transitions the spec is written about, and the canonical names to use in rules. `load_world` is how to read the model into your context: with no argument an outline of all of it, with `focus` the part the request touches. The `spec-read` skill says how to read the rest: the part a task touches, then single rules.
- `check_impact` with the concepts and actors the request is about: the invariants that must go on holding, the transitions and code involved, open disputes and unimplemented work around them.
- `list_documents`, then `get_document` for those the request touches.
- `get_context` with the paths you expect to change: the rules that already cover them.
- `list_requirements`: some of the work may be on the list already.
- The code itself, far enough to know which files each part will touch.

If the project is not set up, or has no spec for this area, tell the user. `document_project` covers documenting existing code.

## 2. Agree the rules

Tell the user the rules you would record, in plain words, and where the request conflicts with a confirmed rule. Ask only about choices that are theirs and change the result. If they have already decided, do not ask again.

Then save:

| What | How |
|---|---|
| A new rule the user asked for or agreed to | `add_requirements`, basis `request`, each with a concrete example and a `feature` tag |
| A new document for a new feature area | `write_document` first, with the `paths` it will cover |
| A changed confirmed rule, once the user agreed to the change | edit the sentence in the spec file, then `adopt_edits` |
| A new or changed concept, state value, actor or transition | `record_domain`, after the rules it points to are saved: name them by address in `invariants` or in the transition's `rules` |
| A choice that shapes the work, and why | `record_decisions`, `decisions` |
| Something nobody has decided, including your own ideas | `record_decisions`, `questions` |

A rule is one sentence about one observable behavior, in the present tense. Leave out file and function names: those belong in the plan. Never record a guess as a rule. Only the user can confirm an observed rule, settle a dispute or remove a rule.

Keep the domain model current yourself: it carries no labels and waits for nobody's approval, and `record_domain` refuses only a model that does not validate. Feature rules stay in the feature documents that own them; the domain document only points to them. When the project has no domain model yet, `record_domain` creates it with the first entry: record what this change is about.

Finish with `check_spec` and fix its errors, and what it advises about the domain model.

## 3. Read the work list again

Call `list_requirements` for the feature, then once more without the tag filter: a reworded older rule often lacks the tag. Follow `next_cursor` to the end. Take all three kinds:

- **new**: no code was ever written.
- **changed**: `was` holds the old wording and the code that implements it, which is what to change.
- **to_remove**: a removed rule whose code is still there.

An old rule that shows as unimplemented may be built and never cited, or built except for one clause. Compare each clause with the code before you put it in a slice. A rule that waits for a decision of the user goes under "Rules left out" with that question: in a slice it would keep the plan open.

## 4. Write the plan

Save it as `plans/<YYYY-MM-DD>-<short-name>.md` at the project root, never in the spec folder. `plans/**` should be in `exclude` in `.speckeeper/project.toml`, so that old plans are not read as source. If it is missing, say so and add it with the user's agreement.

```markdown
# <What this delivers>

Status: draft
Written: <date>

## Goal
Two or three sentences.

## Slices
### 1. <Name>
- Rules: app.search#FILTER-01, app.search#FILTER-02
- Files: the ones it will edit or create
- Approach: what is not obvious from the rules and the code
- Tests: what to add, and the command that runs just those
- Depends on: nothing | slice N
- Run: inline | subagent, can run beside slice N

## Risks
## Out of scope
## Rules left out, and why
```

- SpecKeeper reads the plan to show its progress. Keep these as they are in the template: the `Status:` and `Written:` lines, the `## Slices` heading, a numbered `###` heading per slice, and a `- Rules:` line with full addresses separated by commas. The status is draft, approved or done.
- Name rules by address. Do not copy their text or note their status: both go out of date, and the spec has them.
- Every rule on the work list for this change is in exactly one slice or under "Rules left out".
- Name in a slice's approach the invariants from `check_impact` that it could break.
- A slice leaves the project working and its rules citable. Put shared types and interfaces in an early slice.
- Two slices can run side by side only when they share no file. Compare the lists, including tests, registries and index files.
- Mark a slice for a subagent when it is large enough that its detail would crowd out the rest. Small ones are done inline.

## 5. Stop

Show the user the slices, the risks and any open question, with the plan's path. Do not start building until they approve. If they already told you to go on and build, that is the approval.

Then set `Status: approved` and continue with the `spec-build` skill, here or in a new session given the plan's path. Where there are no skills, the tool `get_workflow` returns its text.
