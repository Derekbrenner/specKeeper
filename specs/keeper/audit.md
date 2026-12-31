---
schema: 1
id: keeper.audit
kind: behavior
status: draft
title: Auditing the specification
paths:
  - src/pipeline/audit.ts
  - src/model/audit.ts
  - src/cli/audit.ts
links:
  - {rel: depends_on, target: keeper.format}
  - {rel: depends_on, target: keeper.apply}
  - {rel: depends_on, target: keeper.privacy}
  - {rel: related_to, target: keeper.document}
  - {rel: related_to, target: keeper.workspace}
rule_tags:
  AUDIT-01: { feature: audit }
  AUDIT-02: { feature: audit }
  AUDIT-03: { feature: audit }
  AUDIT-04: { feature: audit }
  AUDIT-05: { feature: audit }
  AUDIT-06: { feature: audit }
  AUDIT-07: { feature: audit }
  AUDIT-08: { feature: audit }
  AUDIT-09: { feature: audit }
  AUDIT-10: { feature: audit }
  AUDIT-11: { feature: audit }
  AUDIT-12: { feature: audit }
  AUDIT-13: { feature: audit }
  AUDIT-14: { feature: audit }
  ONT-01: { feature: ontology }
---

## Intent
A developer can have the whole specification read at once and put in order: rules that say the same thing become one, rules in the wrong document move, rules that describe no behavior of the product go, and contradictions are settled or asked about. An import writes each feature by itself, so this is the only place where overlap between documents can be seen.

## Requirements
- [AUDIT-01] `speckeeper audit` has a model read every document and rule of the specification together, with the lines each rule cites, and corrects what it finds without asking about each correction.
- [AUDIT-02] Before anything is sent, an audit shows what would be sent and the estimated cost and waits for approval or `--yes`; `--dry-run` shows every correction and writes nothing.
- [AUDIT-03] Observed rules that state the same behavior become one rule in the document that owns it, which keeps every distinct source and test the merged rules cited.
- [AUDIT-04] An exact value or condition that a merged rule stated and the remaining rule does not is named in the audit's report.
- [AUDIT-05] An observed rule in the wrong document moves to the one it belongs in with its citations, and documents that together describe one feature become one document that covers the code of all of them.
- [AUDIT-06] An observed rule that is no requirement of the product, because it is about vendored code, a license or a test fixture or states only what whoever built it was free to decide, is removed, and a later import does not propose it again while the code it cited is unchanged.
- [AUDIT-07] When two observed rules contradict each other and the lines they cite show which is right, the audit corrects the wrong one; when they do not, it records an open question that names both and changes neither.
- [AUDIT-08] An audit never changes, moves or removes a confirmed or disputed rule: what it would do with one is listed as a suggestion for the developer.
- [AUDIT-09] Every correction is checked before it is written: one that names a rule that does not exist, touches a rule twice or would leave a rule without a source is dropped and reported, and one that spans several files is written in all of them or in none.
- [AUDIT-10] `speckeeper audit --undo` puts back every spec and evidence file as it was before the last audit, also where they were never committed, and refuses, naming the files, when one has changed since.
- [AUDIT-11] An audit ends with the number of documents and rules before and after, and lists each merge, move, removal and correction with its reason, the open questions it recorded and its suggestions.
- [AUDIT-12] A specification too large for one request is audited in several, with related documents together, and every request carries the list of all documents; the report says that it was split.
- [AUDIT-13] An audit of a specification that an audit has just put in order and nobody has changed since writes nothing when the model proposes nothing, and says that nothing needed correcting.
- [AUDIT-14] Observed rules that each state a detail of one capability become one rule that states the capability, and what it no longer says is named in the report as for any merged rule.
- [ONT-01] `speckeeper audit` keeps rules in the feature documents that own them to preserve stable `doc#ID` addresses, normalizes observed rule wording to the `domain` document's canonical concept and actor names, reconciles the `Model` YAML (`concepts`, `transitions` and `invariants` pointers) with the specification, and updates superseded rule pointers in `Model` to their active successors.

## Examples
- [AUDIT-01] In a project of 36 documents and 381 rules, one command reads all of them and ends with the corrected documents in the working tree.
- [AUDIT-02] `speckeeper audit` shows 36 documents and an estimate and waits. With `--dry-run --yes` it prints the diff, and every spec and evidence file is byte for byte as before.
- [AUDIT-03] Three rules in three documents say which origins may connect. One remains, citing all three places in the code.
- [AUDIT-04] Two rules give retry limits of 10 and 60 seconds and the merged rule says only that retries slow down: the report names 10 and 60 seconds with the rules that held them.
- [AUDIT-05] The port of the asset server moves to the implementation document. The documents Dev server, Dev server helpers and Project scripts become one named Running the game, and a change to any of their files still concerns it.
- [AUDIT-06] Ten rules about a vendored image decoder and one about the colour of an outline are removed, each with its reason in the report. Documenting the project again does not bring them back.
- [AUDIT-07] One rule says a door opens at any speed and another only above 0.5: the cited line compares with 0.5, so the first is corrected. Where the lines settle nothing, the question is listed among the open questions.
- [AUDIT-08] A confirmed rule and an observed rule say the same: the observed one is merged into the confirmed one, whose wording stays. Two confirmed rules that overlap are both left and listed as a suggestion.
- [AUDIT-09] A merge names a rule that is not in the specification: it is dropped and reported, and the other corrections go ahead. A move into a document the developer has uncommitted edits in leaves the rule where it was.
- [AUDIT-10] After an audit of specs that were never committed, undo restores all 36 documents byte for byte. After a rule was confirmed in one of the audited documents, undo names that document and changes nothing.
- [AUDIT-11] The report begins with 36 documents and 381 rules before and 13 and 226 after, and lists the merge of three origin rules with the addresses that went into it.
- [AUDIT-12] A specification of 3,000 rules is audited in four requests, and the report says so because overlap between two parts can be missed.
- [AUDIT-13] The second audit in a row finds nothing: no file changes, and the run is recorded as unchanged.
- [AUDIT-14] Six rules about how a copy glows, is retried and is outlined while it is not saved become one: a copy that could not be saved is clearly marked and tried again. The report names the glow and the outline with the rules that held them.
- [ONT-01] An audit normalizes three observed rules saying "marker" to `TrustLabel`, links `keeper.format#DOC-03` under `LocalId`'s `invariants` without moving `DOC-03` out of `keeper.format`, and updates a superseded pointer from `DOC-01` to `DOC-16`.

## Boundaries

The audit judges the specification, not the code. It does not look for undocumented behavior, which is what documenting code does, and it does not compare rules with new commits, which is what sync does. It never runs on a schedule.
