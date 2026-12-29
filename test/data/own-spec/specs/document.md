---
schema: 1
id: keeper.document
kind: behavior
status: draft
title: Documenting code and writing specs
paths:
  - src/project/**
  - src/pipeline/document.ts
  - src/pipeline/survey.ts
  - src/pipeline/plan.ts
  - src/pipeline/match.ts
  - src/model/**
  - src/context/**
links:
  - {rel: depends_on, target: keeper.format}
  - {rel: depends_on, target: keeper.privacy}
---

## Intent
A developer gets a useful first specification of existing code in one command, or writes a new one in any editor, without learning a workflow.

## Requirements

- [NEW-01] `speckeeper init` creates `.speckeeper/project.toml` with a project ID, spec root and exclusions, and adds `.speckeeper/local/` to .gitignore. It works in a Git repository, an empty directory or a folder without Git.
- [NEW-02] `speckeeper document [paths]` surveys tracked files under the given paths after exclusions. It proposes feature documents with path globs. Before any file is sent, show the documents, file counts and estimated cost and wait for confirmation or `--yes`.
- [NEW-03] Ask the model for observable behavior only, never implementation narration or invented rationale. Each rule carries evidence as a path, line range and a quote found inside that range. Name covering tests where they exist and draw the example from one when possible. Default to at most 12 rules per document per run.
- [NEW-04] Verify every evidence reference mechanically against the analyzed commit. Drop a rule whose path, range or quote fails and report it. Write surviving rules as observed in a draft document with its evidence file.
- [NEW-05] Make reruns idempotent. Match proposed rules to existing ones. Add only new behavior. Never change a confirmed or hand-edited rule and never duplicate a rule.
- [NEW-06] End each run with at most ten rules worth confirming, each with a reason. Rank untested rules, public interfaces and rules the model flags as likely decisions first.
- [NEW-07] Treat hand-written Markdown as first class. `speckeeper new <id>` scaffolds a document. `speckeeper check` validates without a model. `speckeeper check --fix` allocates IDs for items tagged with a bare prefix such as `[LASER]`, and repairs evidence that no longer matches the Markdown.
- [NEW-08] `speckeeper confirm <address>` removes the observed marker from one rule, several rules or a whole document. Deleting the marker by hand is equivalent.
- [NEW-09] `speckeeper context <paths or query>` prints the rules covering those paths or matching the text, with labels and addresses, for an agent to read. It calls no model.
- [NEW-10] `speckeeper reject <address>` removes an observed rule and its examples and records the rejection. It refuses a confirmed rule.

## Examples

- [NEW-01] In a folder without Git, init succeeds and later commands report the revision as unknown.
- [NEW-02] `speckeeper document src/combat` lists one proposed document, two files and an estimated cost, then waits.
- [NEW-03] The LASER-01 rule cites src/combat/weapons.ts lines 14 to 17, quotes `target.health -= LASER_DAMAGE;` and names the test “laser damages on the firing tick”. No Rationale section is written.
- [NEW-04] Replaying fixtures/document/response.json gives fixtures/document/expected.md byte for byte. Replaying response-fabricated.json gives the same file and reports the BEAM rule as dropped.
- [NEW-05] Running document a second time changes no bytes. After LASER-01 is confirmed, a rerun leaves it confirmed.
- [NEW-06] LASER-01 leads the list with the reason that damage timing is a gameplay decision the code cannot justify.
- [NEW-07] A developer adds `- [SHIELD] Shields absorb damage before health.` and an example. `check --fix` rewrites both tags to SHIELD-01 and the rule is confirmed.
- [NEW-08] `speckeeper confirm combat.weapons#LASER-01` gives fixtures/document/expected-confirmed.md byte for byte.
- [NEW-09] `speckeeper context src/combat/weapons.ts` prints three rules, one marked confirmed and two observed, with zero provider requests.
- [NEW-10] `speckeeper reject combat.weapons#AUTOCANNON-01` removes two lines. Rejecting confirmed LASER-01 fails with an explanation.

## Rationale
The first run decides whether the tool gets a second one. It has to produce something worth reading without asking for review. Mechanical evidence checks remove the worst model failure, a confident rule about code that does not exist.
