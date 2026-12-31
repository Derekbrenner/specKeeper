# Does the domain Model help an agent find what a change could break?

Status: draft
Written: 2026-12-31

## Goal

Decide in one working day whether `plans/2026-12-31-domain-ontology.md` is worth building in full. That plan settles the shape (a `## Model` YAML block in `specs/domain.md`, rules left in their owning documents, the whole thing agent-managed) and its slice 6 tests what the model writes on bomberman. One question is left, and this experiment answers it:

**Given a change, does an agent with the Model find the rules it could break more completely than an agent with today's `context`, tags and search?**

The reader of the Model is an agent. Nothing in this experiment or in the feature waits for a person to approve, review or confirm: every result is scored mechanically against an answer key written before the Model exists.

The test area is rule identity in SpecKeeper itself. A change to how requirements move between documents leaves the allocator untouched and its quote still matching, yet a caller now forgets an ID the source document already used. `keeper.format#DOC-03` is at risk and no changed file is under its paths.

## What this replaces

This plan is a rewrite. Dropped from the earlier draft, and why:

- YAML as the storage format for the whole spec: decided. Rules stay Markdown; only the Model is YAML.
- The concept-browsing prototype and reader usability test: the World view is slice 5 of the ontology plan and waits for this result and for bomberman.
- Reviewed claim mappings with fingerprints and a person re-approving them: there is no approval step. A pointer that goes stale is found by `check`, as the ontology plan's `ONT-02` advice already says.
- A separate pilot schema (`facts`, `claims`): the pilot uses the ontology plan's own schema, so the file written here becomes the first draft of SpecKeeper's `specs/domain.md` if the result is good.

## Scope

Everything lives in `experiments/ontology/` on main. No product file, spec, evidence file, prompt or installed command changes, and the pilot project is never registered for upkeep. Deleting the folder after saving the findings ends the experiment. If slices 1 and 2 of the ontology plan are already built when this starts, use their loader in place of the throwaway one in slice 2.

The rule addresses below name existing behavior to exercise. They authorize no new product behavior.

## Slices

### 1. Freeze the answer key and the baseline
- Rules: keeper.format#DOC-03, keeper.authoring#MOVE-01, keeper.citations#RENEW-01, keeper.checks#CHECK-02
- Files: experiments/ontology/cases.md, experiments/ontology/baseline.md
- Approach: Record the revision. Write three impact questions (moving a rule, recreating a document, allocating after a retirement) and for each the rule addresses a correct answer must name, with the reason, before any Model is written. Hold back one variation of each question for slice 4. Then record what exists today: for each question run `speckeeper context` with the changed paths and with a text query, and list rules by tag. Record rules missed, rules returned that do not matter, and the size of the output in words. No model calls.
- Tests: `node --test test/id-reuse.test.ts test/renew.test.ts test/checks.test.ts` on the clean revision, recording what existing tests already catch.
- Depends on: nothing

### 2. Write the Model and answer the questions from it
- Rules: keeper.format#DOC-03, keeper.format#DOC-05, keeper.authoring#MOVE-01
- Files: experiments/ontology/domain.md, experiments/ontology/model.ts, experiments/ontology/model.test.ts
- Approach: Write a `## Model` block in the ontology plan's schema for this area only: concepts `document`, `requirement` and `local_id` with state axes, relations and `invariants` pointers; the actors that move and add rules; transitions `add`, `move`, `retire` and `allocate` with their `rules` pointers. Record how long it takes. Load it with the existing `yaml` and Zod dependencies, rejecting duplicate names, ambiguous aliases, undeclared state values and addresses that resolve to no in-force rule. Answer each question three ways from the same vocabulary: today's baseline, a flat list (rules that mention the concept by name or alias) and the full Model (following relations, invariants and transitions). For every rule the full Model adds over the flat list, print the path that found it.
- Tests: `node --test experiments/ontology/model.test.ts`: a valid model, one failure per diagnostic, a relation cycle that terminates, and a renamed concept whose pointers still resolve.
- Depends on: slice 1

### 3. One behavioral check, independent of the Model
- Rules: keeper.format#DOC-03, keeper.authoring#MOVE-01, keeper.checks#CHECK-05
- Files: experiments/ontology/freshness.test.ts
- Approach: This is what a transition's optional `check` identifier would point at, measured on its own so its value is not credited to the Model. Patterned on `test/id-reuse.test.ts`: drive the real add, move, retire and add-again paths in temporary repositories, keep an independent set of every ID each document has used, and compare each new ID with that set. Never derive the expected answer from the allocator under test. Include a deliberately faulty caller that drops prior IDs while `src/documents/ids.ts` is unchanged.
- Tests: `node --test experiments/ontology/freshness.test.ts`: empty history, mixed prefixes, gaps, retirement, moves with and without a collision, recreation. The faulty caller must fail with a trace naming the document, the steps, the used IDs and the ID given.
- Depends on: slice 1

### 4. Agent trial on the held-out questions
- Rules: keeper.agents#ONT-02, keeper.checks#CHECK-01
- Files: experiments/ontology/trial.md
- Approach: The real test of an agent-managed feature. For each held-out variation, give a fresh subagent the diff and the question "which rules could this break, and why?" under two conditions: the output of today's `get_context` for the changed paths, and that output plus what `check_impact` would return from slice 2. Run each condition three times, since answers vary. Score every answer against the key from slice 1: rules missed, rules named wrongly, words of context supplied. Then replay two changes that should force a Model edit (rename a concept, reword a rule an `invariants` pointer names) and record how many Model edits were needed and whether the loader flagged the stale pointer without help.
- Tests: scoring is a count against `cases.md`; record every run, including bad ones, and the provider cost.
- Depends on: slices 2 and 3

### 5. Write the findings and apply the decision
- Rules: keeper.checks#CHECK-05
- Files: experiments/ontology/findings.md
- Approach: One page: the three-way comparison from slice 2, the trial scores from slice 4, what the check in slice 3 caught that existing tests did not, minutes to write the Model and edits to keep it true. Apply the thresholds below as written and state the outcome. Run the existing test suite and typecheck and confirm no file outside `experiments/ontology/` changed.
- Tests: `node --test experiments/ontology/*.test.ts` twice on the same inputs gives the same sorted findings.
- Depends on: slice 4

## Decision

Thresholds are fixed before the runs so the outcome follows from the counts.

- **Build the ontology plan in full** when, on at least two of the three held-out questions, agents given the Model miss fewer rules than agents without it and name no more wrong ones, and at least one of those rules was reached through a relation or transition that the flat list does not have.
- **Build a narrower version** when the flat list does as well as the full Model. Keep concepts, aliases and `invariants` pointers; drop `relations`; keep `transitions` only for what the World view draws. Update the ontology plan before building.
- **Stop** when today's `context` does as well as both. Archive the findings and keep slice 3's cases as ordinary regression tests if they caught anything.
- **The check in slice 3 is judged separately.** It is kept when it catches the faulty caller with a trace, fails on no benign case, and existing tests did not already catch the defect.

A Model built around three known questions can look better than it is. That is why the trial uses held-out variations, and why a good result here still leaves bomberman (slice 6 of the ontology plan) as the test on a second project.

## Out of scope

- Solver integration, a general expression language, automatic extraction of the Model from code (the ontology plan's slice 4) and any production UI.
- Running project code from a model file. The Model names a check; only the project's own test runner runs it.
- Any step that needs a person to confirm, approve or review an entry.
