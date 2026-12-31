---
schema: 1
id: keeper.authoring
kind: behavior
status: draft
title: Writing and rearranging the specification
paths:
  - src/authoring/**
  - src/guide/**
links:
  - {rel: depends_on, target: keeper.format}
  - {rel: depends_on, target: keeper.requirements}
  - {rel: depends_on, target: keeper.apply}
  - {rel: related_to, target: keeper.agents}
  - {rel: related_to, target: keeper.document}
rule_tags:
  GUIDE-01: { feature: authoring }
  GUIDE-02: { feature: authoring }
  PROSE-01: { feature: authoring }
  PROSE-02: { feature: authoring }
  PROSE-03: { feature: authoring }
  BATCH-01: { feature: authoring }
  BATCH-02: { feature: authoring }
  BATCH-03: { feature: authoring }
  BATCH-04: { feature: authoring }
  MOVE-01: { feature: authoring }
  MOVE-02: { feature: authoring }
  ADOPT-01: { feature: authoring }
  ADOPT-02: { feature: authoring }
  ADOPT-03: { feature: authoring }
  ADOPT-04: { feature: authoring }
  DECIDE-01: { feature: authoring }
  DECIDE-02: { feature: authoring }
  ADVICE-01: { feature: authoring }
  BATCH-05: { feature: subsections }
  PROSE-04: { feature: subsections }
  ONT-01: { feature: ontology }
  ONT-02: { feature: ontology }
  ONT-03: { feature: ontology }
---

## Intent
An agent, or the developer, can write a whole specification and keep rearranging it: follow one playbook, write documents and prose, add many cited rules at once, move rules, record decisions, and edit the files directly and have the edits reconciled. What the code does is always recorded as observed.

## Requirements
- [GUIDE-01] {observed} One playbook says how to document a project: which documents to write, at what level, how to cite the code and with which tools. `speckeeper guide`, the agent tool `document_project`, the agent prompt of the same name and the headless job `speckeeper describe` all give the same text, word for word.
- [GUIDE-02] {observed} `document_project` returns, beside the playbook, what the project has already: whether it is set up, its documents with kind and rule count, how many decisions and open questions are recorded, and what to do next. It works in a folder that is not set up, and says there to run `speckeeper init`.
- [PROSE-01] {observed} `write_document` creates a document from an ID, a kind and a title, or changes the title, covered paths, links or named prose sections of one that exists. A section given replaces the section of that heading or is added at the end, an empty value takes it out, and everything not named stays byte for byte.
- [PROSE-02] {observed} `write_document` never writes Requirements, Examples, History or the entries of the decisions document, and refuses prose that holds a heading of level 1 or 2. When one section of a call is refused, none is written.
- [PROSE-03] {observed} `remove_document` deletes a document with its evidence and any archived rules in it. It refuses while the document has a rule in force or another document links to it.
- [BATCH-01] {observed} `add_requirements` adds several rules to one document in one call, on a stated basis. On basis `code` each rule must cite the code; every path, line range, quote and test name is checked, and the rule is recorded as observed and shows as implemented.
- [BATCH-02] {observed} On basis `request`, for what the person asked for and is not built yet, `add_requirements` records each rule as confirmed and unimplemented, and refuses one that cites code or tests.
- [BATCH-03] {observed} Each rule of a batch is checked on its own: those that hold are written, and each other one comes back with its position and what is wrong, so that only it is sent again. The call is an error only when none could be written.
- [BATCH-04] {observed} A rule can name a general rule in force that it refines, as one that restates it with today's exact values. Reading either rule's document then shows the address of the other.
- [MOVE-01] {observed} `speckeeper move <address>... --to <document>`, and the agent tool `move_requirements`, move rules to an existing document with their text, label, examples, tags and evidence. A rule keeps its ID unless the target has ever used it, and then gets the next free one with that prefix. The run records each old and new address, and rules that refine a moved rule follow it.
- [MOVE-02] {observed} A move is all or nothing: it is refused as a whole when a rule is unknown, archived, disputed or already in the target, or when a file cannot be changed. Text elsewhere that names an old address is not changed; the result lists each document where that is so.
- [ADOPT-01] {observed} After spec files were edited directly, `speckeeper adopt`, and the agent tool `adopt_edits`, reconcile them with their evidence as one run: rules written with a bare tag get their IDs, new and reworded rules are recorded as entered by whoever ran it, and evidence of rules that are gone is dropped. When nothing changed outside a run it writes nothing and records no run.
- [ADOPT-02] {observed} Adopting carries the evidence of a rule that was cut and pasted to another document or given another ID only when exactly one rule can be the one it was recorded for. Otherwise it keeps the evidence where it is, lists it with the candidates and ends as not ok. `--carry <old address>=<new address>` settles each one.
- [ADOPT-03] {observed} Adopting leaves a document with errors alone, names it and ends as not ok, and still adopts the edits of the others.
- [ADOPT-04] {observed} `speckeeper adopt --dry-run` lists the documents and rules that changed outside a run and writes nothing. It lists rules before any is matched, so a moved rule appears as gone in one place and new in the other.
- [DECIDE-01] {observed} A project's decisions and open questions live in one document of kind decision, created on first use, under the sections Decisions and Open questions. A decision states the choice today, why, what depends on it and where to change it. An open question states what is to be decided and what happens today. Either can name the rules it concerns.
- [DECIDE-02] {observed} `record_decisions` finds entries by title, whatever the case: an existing title updates that entry and keeps the fields left out, a new title adds one, and an entry can be taken out. When one entry is refused, or names a rule that is not in force, nothing is written.
- [ADVICE-01] {observed} The agent tool `check_spec` returns the errors and notes `speckeeper check` reports and, apart from them, advice on what the playbook expects and is missing, such as a rule without an example or a project with no recorded decision. Advice never makes the check fail.
- [BATCH-05] `add_requirements` and `speckeeper add` can name the sub-section a rule goes into, and create it with a description when the document has none of that name.
- [PROSE-04] `write_document` can set or change the description of a named sub-section without touching its rules, and reading a document through the agent tools returns each rule's sub-section and each sub-section's description.
- [ONT-01] `list_domain` reads the project's concepts, actors, transitions and referenced invariants, and `record_domain` lets an agent or CLI command freely create, update, rename or remove concepts, actors and transitions—verifying cited code ranges and referenced rule addresses mechanically, with no human-only approval gate.
- [ONT-02] `check_spec` advises when a project with behavior rules has no `domain` document, when a rule uses an alias instead of a canonical concept or actor name, when a declared state value is never reached by any transition, or when an `invariants` or `transitions` pointer names a superseded rule that has an active successor.
- [ONT-03] The documentation playbook, `speckeeper describe` and the agent server's opening instructions direct agents to establish and maintain the `domain` document's `Model` YAML (concepts, stored versus derived state, actors, transitions and `invariants` links) before writing feature documents in that canonical vocabulary, keeping rules in the feature documents that own them.

## Examples
- [GUIDE-01] `speckeeper guide` prints the playbook and nothing else, and an agent that calls `document_project` gets the same text. `speckeeper guide --json` carries it in a field.
- [GUIDE-02] In a project with no spec it lists no document and says to read the code and then create each document. In a folder without a project it still returns the playbook, and `write_document` there is refused.
- [PROSE-01] Writing Boundaries again in app.product changes that section only, and Intent and the organization table stay as they were.
- [PROSE-02] A call that writes a Flow section containing `## Examples` together with a valid section changes nothing and says why.
- [PROSE-03] app.scratch still has one rule and is refused. After that rule is moved to app.links, its file and its evidence file are both gone.
- [BATCH-01] Three rules read from a reading-list app arrive as SAVE-02, ORDER-01 and TAG-02, each observed with its citation. A rule sent without a citation is refused.
- [BATCH-02] "A saved link can be deleted." on basis `request` becomes confirmed DELETE-01 and is listed as left to build.
- [BATCH-03] Of three rules one quotes text that is not in the cited lines: two are written, and the answer says 2 of 3 and names the wrong quote.
- [BATCH-04] app.implementation#SAVE-01, the exact refusal message, refines app.links#SAVE-02, and reading app.links shows SAVE-02 as refined by it. Naming a rule that does not exist is refused.
- [MOVE-01] `speckeeper move app.links#TAG-01 --to app.implementation` gives app.implementation#TAG-01 with the same citations. app.scratch#ORDER-01 moved to app.links, which has used ORDER-01, becomes app.links#ORDER-02.
- [MOVE-02] Moving TAG-01 together with NOPE-01, which does not exist, moves neither and names NOPE-01.
- [ADOPT-01] An agent types `- [LOCAL] {observed} Links stay on the user's machine.` into a new document and calls `adopt_edits`: the rule becomes LOCAL-01, is of origin agent, and is listed as observed and citing no code. A second call reports nothing to adopt.
- [ADOPT-02] TAG-01 is moved and reworded in one edit: its evidence stays, with app.implementation#TAG-01 as candidate. `speckeeper adopt --carry app.links#TAG-01=app.implementation#TAG-01` then attaches it.
- [ADOPT-03] With a wrong kind in broken.md and one rule reworded in links.md, the errors of broken.md are reported and the rewording is recorded.
- [ADOPT-04] After TAG-01 is cut from links.md and pasted into implementation.md, the dry run lists app.links#TAG-01 as gone and app.implementation#TAG-01 as new; the real run reports one move.
- [DECIDE-01] The first `record_decisions` in a project whose product document is app.product creates app.decisions, and `list_decisions` returns its entries. A decision given only its choice is refused with the missing parts named.
- [DECIDE-02] Recording "storage" with only a new reason changes the reason of the entry Storage and keeps its choice.
- [ADVICE-01] A project with cited rules and no decisions document passes the check with one piece of advice: no decision is recorded.
- [BATCH-05] Adding SHAPE-06 with sub-section "Blast shapes" puts it at the end of that sub-section. Naming "Chain reactions", which does not exist, adds the heading, the given sentence and the rule at the end of Requirements.
- [PROSE-04] Changing the description of "Blast shapes" rewrites the two sentences under that heading and leaves SHAPE-01 to SHAPE-05 as they were. `get_document` lists the sub-section with its description and the IDs of its rules.
- [ONT-01] Calling `record_domain` with a schema quote writes `requirement` and its citation, and a later agent call adds a state value or renames an alias without being refused by an approval gate.
- [ONT-02] `check_spec` reports advice when `label` declares a state value no transition mentions or when `invariants` still names `DOC-01` after `DOC-16` superseded it.
- [ONT-03] `speckeeper guide` and `document_project` instruct the agent to record `app.domain`'s `Model` YAML right after reading the code and to reference rules by address in `invariants` and `transitions` rather than moving feature rules into `app.domain`.

## Rationale

Markdown is the right place to write prose and word rules, but a file edit cannot carry the evidence beside it. These operations carry it, and adopting brings the two together after a direct edit. Evidence attached to the wrong rule would be worse than none, so nothing is matched by guessing. The playbook is one text so that every agent, however it is started, works to the same level.
