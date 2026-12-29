---
schema: 1
id: keeper.requirements
kind: behavior
status: draft
title: Requirements, implementation status, tags and copy
paths:
  - src/requirements/**
links:
  - {rel: depends_on, target: keeper.format}
  - {rel: depends_on, target: keeper.git}
  - {rel: depends_on, target: keeper.apply}
---

## Intent
A developer or agent can see what is left to build, add a requirement before its code exists, say which code carries it out, group rules for planning and carry decisions into a new project. The trust label says who decided a rule; the implementation status says how far the code is known to follow it. The two never mix.

## Requirements

- [REQ-01] Give every rule in force one implementation status, worked out on each read from its evidence and the files that evidence cites, and never written in the Markdown: unimplemented (no code cited), implemented (every cited source still holds its quote), verified (implemented, and a named test exists in its file) or stale (a cited file or quote is gone). A quote that only moved within its file still counts.
- [REQ-02] `speckeeper implement <address>` cites the code that implements a confirmed rule, as a path, a line range and a quote inside it, and optionally tests by file and name. Check every reference first and record nothing if one fails. Citing again replaces the citations and `--clear` removes them. It changes no rule text and no label. Refuse a disputed rule, and an observed rule whose citations a run wrote.
- [REQ-03] Never run tests. Verified means only that a test of that name exists in its file. Beside each rule, say that the test was created and not run.
- [REQ-04] `speckeeper requirements` lists every rule with its label, status, origin, tags and citations, filtered by any of them and by document, path or text, and with `--group-by` counts rules per value of a tag. It compares citations with the working tree unless told not to, and calls no model.
- [REQ-05] `speckeeper add <document> --text <rule> --example <text>` adds a confirmed rule with at least one example, creating the document when no document has that ID. The rule starts unimplemented. Refuse a sentence that is already a rule of the document.
- [REQ-06] Record who entered each rule and through what: a person's command, an agent through a named tool with the client's name as it gave it, or a copy from another project. List rules by origin: hand, agent, import, document, sync or session.
- [REQ-07] Sync never disputes, rewrites or retires a confirmed rule that cites no code: a change cannot have broken what was never built. It leaves the rule alone and says why. When the model reports that a change does what such a rule says, with verified evidence, record that code as the rule's citation, made by sync at that commit. From then on the rule is disputed like any other.
- [REQ-08] `speckeeper copy --to <folder>` carries every document into another folder, setting the folder up as a project when it is not one. Documents arrive with their IDs, examples, custom sections, tags and History. Every rule arrives confirmed and unimplemented, with a record naming the source project, its commit and the label the rule had there. Hold back a disputed rule unless `--disputed as-written` or `--disputed proposed` names a side.
- [REQ-09] Copy no evidence, citation, run record, checkpoint or other local state. Of a rejected rule carry only its ID, as spent. Never modify the source project. Never overwrite a file in the destination, and skip a document whose ID the destination already has.
- [REQ-10] `speckeeper tag <targets> <key>=<value>` sets, `--remove` clears and `--inherit` resets tags on rules or whole documents in one run, whatever their label. Without arguments it lists the tags in use. A project may declare dimensions and the values each allows in project.toml: an undeclared dimension is a note, and a value outside a declared list is refused. Tags never change a rule's text, label or evidence.

## Examples

- [REQ-01] After `implement` cites `shots >= OVERHEAT_SHOTS` in src/combat/weapons.ts, OVERHEAT-01 is implemented. A line added above the quote leaves it implemented, shown at its new lines. Changing `>=` to `>` makes it stale.
- [REQ-02] `speckeeper implement combat.weapons#OVERHEAT-01 --code src/combat/weapons.ts:20-21 --quote "shots >= OVERHEAT_SHOTS"` records the citation. The same command with a quote that is not in those lines records nothing and says which reference failed. On observed AUTOCANNON-01 it is refused with the advice to confirm first.
- [REQ-03] After the test "a sixth shot in a row does not fire" is named, OVERHEAT-01 reads "implemented, test created (not run)". No test process was started.
- [REQ-04] `speckeeper requirements --status unimplemented` lists OVERHEAT-01 and SHIELD-01. `--group-by feature` prints how many rules each feature has and how many of them are unimplemented.
- [REQ-05] `speckeeper add combat.weapons --prefix SHIELD --text "Shields absorb damage before health." --example "Given 5 shield and a 10 damage hit, health drops by 5."` adds SHIELD-01 as confirmed and unimplemented. Running it again adds nothing and names SHIELD-01.
- [REQ-06] OVERHEAT-01, added by the agent tool `add_requirement`, is listed by `speckeeper requirements --origin agent` with the tool and the day. SHIELD-01, added with `speckeeper add`, is of origin hand.
- [REQ-07] A commit delays laser damage while OVERHEAT-01 cites no code. Sync disputes LASER-01 and leaves OVERHEAT-01 alone with the reason that it is not implemented yet. The commit that adds `overheated` makes OVERHEAT-01 implemented by sync, and a later commit that changes the limit disputes it.
- [REQ-08] Copying the weapons fixture into an empty folder gives the same three rules there, all confirmed and none implemented, and one run record. With LASER-01 disputed in the source it is held back and listed; `--disputed proposed` brings LASER-02 instead.
- [REQ-09] After a copy the source project has no changed file. A destination that already has combat.weapons keeps its own document and the copy reports that one as skipped. AUTOCANNON-01, rejected in the source, is not in the copy, and the next autocannon rule there is AUTOCANNON-02.
- [REQ-10] `speckeeper tag combat.weapons feature=combat` tags all three rules in one run. `speckeeper tag combat.weapons#LASER-01 --remove feature` leaves the other two tagged. With `values = ["combat", "ui"]` declared for feature, `feature=cmbat` is refused.

## Rationale
A label answers "who decided this?" and a status answers "is it built?". Keeping them apart lets a rule be a firm decision long before any code exists, and lets observed behavior be fully cited without anyone having decided it. Status is derived, not stored, so it cannot drift from the code it describes. Tests are named and never run, in line with never executing anything a project contains (keeper.privacy#PRV-03).
