# Application ontology: agent-managed Model YAML, stable rule addresses, LLM guidance and World UI

Status: draft
Written: 2026-12-31

## Goal

Give every SpecKeeper specification a fast, machine-parseable domain ontology inside Markdown without splitting rules into fuzzy sections, moving rules out of the documents that own them, or adding human-approval gates. A `kind: domain` Markdown document (`specs/domain.md`) holds a `## Model` fenced `yaml` block defining typed `concepts` (identity, stored `state` enums, `derived` properties, `relations`, `invariants` rule pointers), `actors` and `transitions` (`axis`, `from`, `to`, `actors`, `touches`, governing `rules` pointers and optional `check` identifiers)—parsed in ~1 ms via `yaml` + Zod with exact line/column diagnostics and mechanically checked code citations in `.speckeeper/evidence/`. Feature rules stay in `## Requirements` of their owning documents so `doc#ID` addresses in plans and decisions never break; agents freely maintain the ontology via `record_domain`, `document`, `sync` and `audit`; and the workspace Reader renders the World view, Concept lifecycles and Actor × Transition matrix directly from the YAML model.

## Slices

### 1. Domain `Model` YAML in Markdown and in-place concept bindings
- Rules: keeper.format#DOC-16, keeper.format#ONT-01, keeper.format#ONT-02, keeper.format#ONT-03
- Files: src/documents/frontmatter.ts, src/documents/document.ts, src/documents/domain.ts (new), src/documents/set.ts, src/documents/book.ts, src/documents/sizes.ts, src/documents/diagnostics.ts, src/documents/index.ts, src/evidence/schema.ts, test/format.test.ts, test/documents.test.ts, test/domain.test.ts (new)
- Approach: Add `domain` to `DOCUMENT_KINDS` in `frontmatter.ts` (leaving `DOC-02` and `## Requirements` untouched everywhere so rules keep one uniform format and stable `doc#ID` addresses) and report an error in `buildSpecSet` when more than one document has `kind: domain`. Add `src/documents/domain.ts` to extract the fenced `yaml` AST node under `## Model` via `fromMarkdown`, parse it with `yaml`'s `parseDocument` and Zod schemas (`concepts`, `actors`, `transitions`), and map every YAML node range back to exact byte offsets, line numbers and columns in the `.md` file. Store optional verified code `sources` for domain entries in `.speckeeper/evidence/<doc>.json` with zero human-confirmation markers or gates. Validate unique slugs, names and aliases across concepts and actors, valid relation and transition references, transition `from`/`to` values against declared `state` enums, and resolved in-force `invariants` and `rules` addresses in `set.ts`. Resolve explicit `[[Name]]` spans (error on unknown target) and whole-word canonical/alias mentions in rule text, reporting alias drift and unreachable state values as advice.
- Tests: `node --test test/format.test.ts test/documents.test.ts test/domain.test.ts`
- Depends on: nothing
- Run: subagent

### 2. Agent-managed domain authoring, ontological checks, impact queries and context
- Rules: keeper.authoring#ONT-01, keeper.authoring#ONT-02, keeper.document#ONT-01
- Files: src/authoring/domain.ts (new), src/authoring/advice.ts, src/authoring/schema.ts, src/authoring/index.ts, src/context/index.ts, src/cli/context.ts, test/context.test.ts (new), test/authoring-domain.test.ts (new)
- Approach: Build `listDomain`, `recordDomain`, `inspectConcept` and `checkImpact` in `src/authoring/domain.ts`: `recordDomain` lets any agent or CLI caller freely create, update, rename or remove concepts, actors and transitions with zero human-only refusal gates, mechanically checking any supplied code `sources` via `checkCitations` and validating referenced `invariants` / `rules` addresses before writing the `## Model` YAML block cleanly. `inspectConcept` resolves a concept or actor by slug, name or alias and returns its YAML fields, checked citations, referenced `invariants`, `transitions` and mentioning rules (all in their owning documents). `checkImpact` takes concepts and optional actors and deterministically returns referenced invariant rules, touching transitions with their cited source ranges, open disputes and unimplemented work-list items. Extend `checkProject` (`src/authoring/advice.ts`) with offline ontological advice: behavior rules with no `domain` document, alias drift in rule prose, declared `state` values never reached by any transition, and `invariants` / `transitions` pointers naming a superseded rule that has an active successor. Upgrade `selectContext` (`src/context/index.ts`) and `speckeeper context` so path and text queries prepend touched Concepts, Actors, Transitions and their referenced invariant rules (from whichever documents own them) ahead of local rules.
- Tests: `node --test test/authoring-domain.test.ts test/context.test.ts`
- Depends on: slice 1
- Run: subagent

### 3. MCP tools, playbook, `describe` and workflow skills (`spec-plan` / `spec-build`)
- Rules: keeper.agents#ONT-01, keeper.agents#ONT-02, keeper.authoring#ONT-03, keeper.workflow#ONT-01
- Files: src/mcp/authoring.ts, src/mcp/tools.ts, src/guide/playbook.md, src/guide/index.ts, src/describe/index.ts, .claude/skills/spec-plan/SKILL.md, .claude/skills/spec-build/SKILL.md, test/mcp.test.ts, test/mcp-authoring.test.ts
- Approach: Add `list_domain`, `record_domain`, `inspect_concept` and `check_impact` to the MCP server (`src/mcp/authoring.ts` and `src/mcp/tools.ts`), include touched `concepts`, `actors`, `transitions` and referenced `invariants` in `get_context` (`tools.ts`) and parsed `model` data in `get_document` (`authoring.ts`), and update `KINDS` and tool descriptions. Update every agent instruction text: rewrite `src/guide/playbook.md` (staying under the 1,700-word cap enforced in tests) and `PLAYBOOK_POINTER` in `src/guide/index.ts` (shared by `speckeeper guide`, `document_project` and `speckeeper describe`) so agents establish and maintain `<ns>.domain`'s `Model` YAML right after reading the code, write feature rules in that canonical vocabulary in the feature documents that own them, and wire `invariants` and `transitions` by `doc#ID` pointer rather than moving rules into `<ns>.domain`. Update `.claude/skills/spec-plan/SKILL.md` and `.claude/skills/spec-build/SKILL.md` (served identically by `get_workflow` and `speckeeper guide plan|build`) so planning calls `list_domain` and `check_impact` and updates `Model` via `record_domain`, and building verifies referenced invariants on every slice review.
- Tests: `node --test test/mcp.test.ts test/mcp-authoring.test.ts`
- Depends on: slice 2
- Run: subagent, can run beside slice 4 and slice 5

### 4. Ontology-first import (`document`), concept-expanded `sync` and address-preserving `audit`
- Rules: keeper.document#ONT-02, keeper.git#ONT-01, keeper.audit#ONT-01
- Files: src/model/prompts.ts, src/model/schema.ts, src/model/findings.ts, src/model/domain.ts (new), src/model/overview.ts, src/model/audit.ts, src/model/verify.ts, src/model/index.ts, src/pipeline/document.ts, src/pipeline/sync.ts, src/pipeline/outcomes.ts, src/pipeline/audit.ts, src/pipeline/audit-plan.ts, test/model.test.ts, test/document.test.ts, test/sync.test.ts, test/audit.test.ts
- Approach: Update `KIND_GUIDE` and `overview.ts` (`QUESTIONS` and `NEEDED` for `domain`) across `src/model/`. In mapped-feature imports (`findings.ts`, `domain.ts`, `pipeline/document.ts`), gather domain findings (entities, values, stored vs. derived state axes, actors, transitions) with checked quotes, write `<ns>.domain`'s initial `Model` YAML so feature `writingRequest`s share its canonical names, and after feature rules get their `doc#ID`s bind `invariants` and `transitions[].rules` to those rule addresses in place without moving rules out of their feature documents. In `sync` (`pipeline/sync.ts`, `prompts.ts`, `outcomes.ts`), include invariant and transition rules referenced by touched concepts among rule candidates and automatically update `<ns>.domain`'s `Model` YAML when code types, state axes or transitions change, with no human gate. In `audit` (`model/audit.ts`, `pipeline/audit.ts`, `pipeline/audit-plan.ts`), keep rules in their owning feature documents to preserve `doc#ID` addresses, normalize observed rule wording to canonical concept/actor names, reconcile `Model` YAML entries and `invariants`/`transitions` pointers with the specification, and update superseded rule pointers in `Model` to their active successors.
- Tests: `node --test test/model.test.ts test/document.test.ts test/sync.test.ts test/audit.test.ts`
- Depends on: slice 2
- Run: subagent, can run beside slice 3 and slice 5

### 5. Workspace World view, Concept lifecycles, Actor × Transition matrix and inline chips
- Rules: keeper.workspace#ONT-01, keeper.workspace#ONT-02, keeper.workspace#ONT-03
- Files: src/server/shared/model.ts, src/server/richtext.ts, src/server/snapshot.ts, src/server/inbox.ts, src/web/src/router.ts, src/web/src/reader/Reader.tsx, src/web/src/reader/Sidebar.tsx, src/web/src/reader/WorldView.tsx (new), src/web/src/reader/ConceptView.tsx (new), src/web/src/reader/AuthorityMatrix.tsx (new), src/web/src/reader/DocumentView.tsx, src/web/src/components/RuleCard.tsx, src/web/src/components/RichText.tsx, src/web/src/pages/Inbox.tsx, test/server/reader.test.ts, test/server/inbox.test.ts, test/web/router.test.ts, test/web/world.test.ts (new)
- Approach: Extend `RichRefSchema` (`src/server/shared/model.ts`) and `src/server/richtext.ts` so resolved concept and actor mentions in rules, examples, prose and decisions travel as closed `RichRef` nodes (`kind: "concept" | "actor"`, never raw HTML per `PRV-05`). Extend the project snapshot (`model.ts`, `snapshot.ts`) with `domain` data directly from the parsed `Model` YAML: Concepts (identity, stored state enums, derived properties, relations, aliases, checked source excerpts, and in-place rule refs grouped into Invariants, Transitions and Mentioning Rules), Actors, all referenced Invariants, and the Actor × Transition matrix. Add `world` and `concept` Reader routes in `router.ts` and a **World / Documents** switch in `Sidebar.tsx`: `WorldView.tsx` renders Concept cards (highlighting stored vs. derived state), the referenced Invariants strip and `AuthorityMatrix.tsx`; `ConceptView.tsx` draws the deterministic state-lifecycle strip directly from `Model` `transitions` (marking transitions whose linked rules are `{disputed}`) alongside grouped rule cards pointing to their owning documents. Update `DocumentView.tsx`, `RuleCard.tsx` and `RichText.tsx` to badge rules referenced as `Invariant` or `Transition` in `Model` and render interactive concept/actor chips, and enrich dispute cards in `src/server/inbox.ts` / `Inbox.tsx` with affected Concepts and Invariants (with zero new human confirmation items); finish with `npm run build:web`.
- Tests: `node --test test/server/reader.test.ts test/server/inbox.test.ts test/web/router.test.ts test/web/world.test.ts && npm run build:web`
- Depends on: slice 2
- Run: subagent, can run beside slice 3 and slice 4

### 6. Trial import against bomberman
- Rules: keeper.document#ONT-02, keeper.git#ONT-01, keeper.audit#ONT-01
- Files: test/trials/bomberman-domain.md (new, the answer key and the recorded results)
- Approach: Slices 1 to 5 test with the model off, so this run is the only check on what the model actually writes. Before running anything, write the answer key by hand from `~/Projects/bomberman/specs/game/` (its spec was written before its code): the expected concepts, stored state axes, actors and transitions, and which rules each invariant should point to. Then copy bomberman to a temporary folder without `specs/`, run `git init` and one commit there, and use a separate `SPECKEEPER_HOME`. Run `speckeeper document` on the copy and compare its `Model` YAML with the key: concepts missed, concepts invented, wrong or missing state values, transitions with wrong endpoints, and invariant pointers that name the wrong rule. Commit one change to the copy that alters a transition (the bomb fuse, say) and run `speckeeper sync`, then `speckeeper audit`, and record whether the model updated the YAML correctly and whether any rule changed address. Fix prompts in `src/model/` and repeat until the result holds; record counts and provider cost for each run. The original bomberman folder is never written to.
- Tests: `speckeeper check` on the copy reports no errors; the recorded comparison in `test/trials/bomberman-domain.md` shows no invented concept and no transition with a wrong endpoint, and lists every miss.
- Depends on: slice 4
- Run: main session, with the model on

## Risks

- **Automatic concept matching on common English words:** If a project names a concept with an everyday word (e.g., `Set` or `Run`), naive substring matching creates noisy bindings and false alias advice. Mitigation: match whole tokens case-sensitively for single-word common nouns or require explicit `[[Run]]` when a name collides with common words, while multi-word or domain-specific identifiers resolve automatically.
- **Playbook word budget (`src/guide/playbook.md`):** An existing test holds the playbook under 1,700 words so agents follow it reliably. Teaching the `domain` document's `Model` YAML requires tightening older prose in `playbook.md` rather than only appending paragraphs.
- **Superseded rule pointers inside `Model` YAML:** When a rule referenced in `invariants` or `transitions[].rules` is reworded (`LASER-01` -> `LASER-02`), the YAML pointer could go stale. Mitigation: follow `{superseded NEW}` chains automatically during `reword` / `adopt` / `audit` and surface advice in `check_spec` whenever a pointer names a superseded ID.

## Out of scope

- Splitting `## Requirements` into separate `Laws` / `Operations` / `Requirements` Markdown sections or moving cross-cutting rules out of their owning feature documents into `domain.md` (dropped to preserve stable `doc#ID` addresses and avoid fuzzy classification).
- Human-approval labels or Inbox confirmation queues on `Model` YAML entries (the ontology is agent-managed and validated mechanically).
- Formal SMT/Alloy theorem proving or executing project code dynamically (`PRV-03`).

## Rules left out, and why

- keeper.document#NEW-22, keeper.document#NEW-23, keeper.document#NEW-24, keeper.document#NEW-25, keeper.document#NEW-26, keeper.workspace#UI-17: belong to `plans/2026-12-29-import-add-or-overwrite.md`.
- keeper.apply#APP-04, keeper.format#DOC-09, keeper.privacy#PRV-06, keeper.review#REV-04, keeper.review#REV-07, keeper.workspace#UI-01, keeper.workspace#UI-03: older uncited rules tracked under Slice 8 of `plans/2026-12-29-plans-renewal-upkeep.md`.
- keeper.product#VALUE-01: open question in `keeper.decisions` awaiting its own measurement plan.
