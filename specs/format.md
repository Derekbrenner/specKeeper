---
schema: 1
id: keeper.format
kind: behavior
status: draft
title: Portable design records
paths:
  - src/documents/**
  - src/evidence/**
  - src/cli/book.ts
links:
  - {rel: depends_on, target: keeper.product}
rule_tags:
  DOC-14: { feature: subsections }
  DOC-15: { feature: subsections }
  SIZE-01: { feature: sizes }
  DOC-16: { feature: ontology }
  ONT-01: { feature: ontology }
  ONT-02: { feature: ontology }
  ONT-03: { feature: ontology }
---

## Intent
A developer or agent can read the current design, and how far to trust each rule, from the project files alone.

## Requirements

- [DOC-02] Write each rule as a list item under Requirements that starts with a unique local ID matching `^[A-Z][A-Z0-9_-]*$` in brackets. Allow one marker in braces after the ID: `{observed}`, `{disputed}`, `{superseded ID}` or `{retired}`. A rule with no marker is confirmed. Write examples as list items under Examples that start with the same ID and carry no marker. Parse headings and list items outside code blocks.
- [DOC-03] Address a rule as doc#ID. Allocate a new ID as its prefix plus the next number above every active or archived ID with that prefix, zero-padded to at least two digits. An observed rule keeps its ID when its text is rewritten. When a confirmed rule changes meaning, move it and its examples to History with `{superseded NEW}` and add the new rule under a fresh ID. Move a removed rule to History with `{retired}`. In History, the item with the marker is the rule and unmarked items with the same ID are its examples. Never reuse an archived ID.
- [DOC-04] An accepted document requires a nonempty Intent and at least one example for every confirmed rule. A missing example on an observed rule is a note. An orphan example is an error.
- [DOC-05] Resolve document-level links with depends_on, refines and related_to. Require resolved targets for accepted files. Reject cycles within refines, report dependency cycles for review and allow mutual related_to.
- [DOC-06] Keep malformed files in place with path and line diagnostics and never write to them. Open unknown schema versions and unknown markers read-only. Validate without a database, Git, network or model. Preserve unknown fields, custom sections, comments and all bytes outside an edited span.
- [DOC-07] Keep provenance in committed `.speckeeper/evidence/<document id>.json`, keyed by local ID. Record origin (document, sync, session or hand), commit, source paths with line ranges, test names, time, model and a digest of the rule text as written. Record dispute details beside the rule. A rule with no entry is valid and treated as hand-written. Markdown is authoritative when the two disagree.
- [DOC-08] Treat an observed rule whose text no longer matches its recorded digest as edited by hand. Report it, never rewrite it and remove its marker on request.
- [DOC-09] Allow one source file initially. Split by independently changing behavior. Keep each rule, its examples and its rationale in one owning document. Link to shared rules by ID.
- [DOC-10] Generate a read-only project view outside specs/ from a consistent snapshot. Put product intent first, then group by path in stable order. Include a contents list, source links, qualified IDs and labels. Never index the generated copy as a source.
- [DOC-11] Record a rejected rule in the evidence file with digests of its text and cited source lines. Never propose it again while those lines are unchanged.
- [DOC-12] Allow optional `tags` and `rule_tags` in the front matter. `tags` gives every rule of the document values in named dimensions, such as `feature: combat`. An entry of `rule_tags`, keyed by local ID, replaces the document's values in the dimensions it names and no others, and an empty value takes one away. A dimension may hold several values. A rule's own tags follow it to a new ID and leave when it leaves Requirements. Malformed tags are errors that hide no rule. An entry that names no rule is a note, and `check --fix` removes it.
- [DOC-13] `speckeeper book` prints the combined view to standard output and writes no file. Its first line marks the text as generated. A Markdown file that starts with that line is never read as a spec document and never sent to a model as source.
- [DOC-14] The Requirements section may be divided into sub-sections by level 3 headings, each with optional Markdown prose between its heading and its rules. A rule belongs to the sub-section it stands under and keeps its address; rules before the first heading belong to none.
- [DOC-15] A write that adds, rewords, moves or removes a rule leaves every sub-section heading and its prose byte for byte as it was. A rule added with a sub-section named goes to the end of that sub-section; one added without goes after the last rule with the same prefix, and otherwise to the end of Requirements.
- [DOC-16] Read UTF-8 Markdown under specs/ with YAML front matter. Require integer schema 1, project-unique id matching `^[a-z][a-z0-9_.-]*$`, nonblank title, kind (product, domain, behavior, architecture, implementation, decision) and status (draft, accepted, superseded, retired). Allow an optional `paths` list of globs naming the code the document covers. Preserve IDs across moves.
- [SIZE-01] The size of a specification is worked out per document and for the project, in characters and estimated tokens, separately for rule text, examples, prose (Intent, sub-section prose and other sections), decisions and everything else, with a total. `speckeeper status` prints it as text and as JSON, and the token figures are marked as estimates.
- [ONT-01] A project has at most one document of kind `domain`, whose `Model` section holds a fenced `yaml` block defining typed `concepts` (kind `entity` or `value`, name, optional aliases, identity, stored `state` axes, `derived` properties, typed `relations`, `invariants` rule addresses and summary), `actors` (name, optional aliases and summary) and `transitions` (concept, optional state `axis` with `from` and `to` values, `actors`, touched concepts, governing `rules` addresses and optional `check` identifier).
- [ONT-02] Optional code `sources` on concepts and transitions in a `domain` document are stored in `.speckeeper/evidence/<document id>.json` and verified mechanically against the codebase like rule citations, while domain model entries carry no human-confirmation gate.
- [ONT-03] Validate the `Model` YAML with line and column diagnostics inside the Markdown file—requiring unique slugs, names and aliases, valid concept and actor references, where a transition's `actors` may name an actor or a concept that itself acts, transition states declared on the target axis and resolved in-force `invariants` and `rules` addresses—and resolve explicit `[[Name]]` references and unambiguous canonical names or aliases in rule text, reporting unknown `[[Name]]` references as errors and alias drift or unreachable states as advice.

## Examples

- [DOC-02] `- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired.` is observed. Deleting `{observed}` makes it confirmed. A fenced snippet containing the same line is ignored.
- [DOC-03] Replacing confirmed firing-tick damage with next-tick damage leaves LASER-01 in History as `{superseded LASER-02}`. With LASER-01 archived, the next laser rule is LASER-02.
- [DOC-04] An accepted document with a confirmed LASER-01 and no LASER-01 example fails. The same document with LASER-01 observed passes with a note.
- [DOC-05] A link to a missing document blocks acceptance. Two documents that refine each other fail validation.
- [DOC-06] A clone containing schema 2 beside a valid schema 1 file reports the unsupported version and still reads the valid file. Editing the valid rule preserves its surrounding CRLF bytes.
- [DOC-07] The evidence entry for LASER-01 names the commit, src/combat/weapons.ts lines 14 to 17 and the test “laser damages on the firing tick”. Deleting the evidence file leaves the document valid.
- [DOC-08] A developer rewords an observed rule and leaves the marker. The next sync leaves the wording alone and status reports one hand-edited rule.
- [DOC-09] Weapon timing and beam rendering can change independently. Keep firing-tick damage in combat.weapons and link to it from rendering.effects.
- [DOC-10] A reader searches the combined view for combat.weapons#LASER-01 and follows its source link. Regenerating unchanged inputs produces identical output.
- [DOC-11] AUTOCANNON-01 is rejected. A rerun of document omits it. After the autocannon code changes, the behavior may be proposed again under a new ID.
- [DOC-12] With `tags: {feature: combat}` and `rule_tags: {LASER-01: {feature: [combat, lasers]}}`, LASER-01 is in both features and HIT-01 in combat only. Superseding LASER-01 moves its entry to LASER-02.
- [DOC-13] `speckeeper book > Project-spec.md` saves a copy outside specs/. Saved under specs/ by mistake, the copy is reported by `check` as a generated copy and adds no document and no rule.
- [DOC-14] Under `### Blast shapes` stand two sentences on what the shapes have in common and then SHAPE-01 to SHAPE-05. combat.bombs#SHAPE-02 is addressed as before, and BOMB-01, above the first heading, is in no sub-section.
- [DOC-15] Adding a rule with prefix SHAPE and no place named puts SHAPE-06 right after SHAPE-05 inside `### Blast shapes`. Removing all five shape rules leaves the heading and its two sentences standing.
- [SIZE-01] A project of 42 rules shows rules 3,740 characters and about 935 tokens, examples 4,093 and about 1,020, prose 2,100 and about 525, decisions 3,650 and about 910, and a total. Two imports are compared by these lines.
- [DOC-16] Moving domain.md to core/ retains app.domain, and a second file with that ID reports both paths and blocks writes to either.
- [ONT-01] Under `## Model` in `app.domain`, a fenced `yaml` block defines `requirement` (`kind: entity`, `aliases: [rule]`, `state: {label: [observed, confirmed, disputed]}`, `derived: {status: [unimplemented, implemented, test-named, stale]}`, `invariants: [keeper.product#TRUST-02]`).
- [ONT-02] Recording `requirement` with a citation to `src/documents/document.ts` stores the verified range and quote in `.speckeeper/evidence/app.domain.json`, and an agent can update its state axes in a later run without waiting for approval.
- [ONT-03] A transition naming undeclared state `archived` on `label` fails `speckeeper check` at its YAML line in `specs/domain.md`, a rule mentioning `[[NoSuchThing]]` fails `check`, and a rule writing the alias `marker` instead of `TrustLabel` passes with advice naming `TrustLabel`.

## Rationale
Stable addresses let an agent find a rule after a file move. An inline marker travels with the rule wherever the text is read, so nobody mistakes observed behavior for a decision. Provenance stays in a side file to keep the Markdown readable.

## History
- [DOC-01] {superseded DOC-16} Read UTF-8 Markdown under specs/ with YAML front matter. Require integer schema 1, project-unique id matching `^[a-z][a-z0-9_.-]*$`, nonblank title, kind (product, behavior, architecture, implementation, decision) and status (draft, accepted, superseded, retired). Allow an optional `paths` list of globs naming the code the document covers. Preserve IDs across moves.
- [DOC-01] Moving weapons.md to combat/ retains combat.weapons. A second file with that ID reports both paths and blocks writes to either.
