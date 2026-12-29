---
schema: 1
id: keeper.document
kind: behavior
status: draft
title: Documenting code and writing specs
paths: ["src/project/**", "src/pipeline/document.ts", "src/pipeline/survey.ts", "src/pipeline/plan.ts", "src/pipeline/match.ts", "src/model/**", "src/context/**", "src/describe/**", "src/pipeline/extract.ts", "src/pipeline/extract-anchor.ts"]
links:
  - {rel: depends_on, target: keeper.format}
  - {rel: depends_on, target: keeper.privacy}
rule_tags:
  DESCRIBE-01: { feature: describe }
  DESCRIBE-02: { feature: describe }
  DESCRIBE-03: { feature: describe }
  DESCRIBE-04: { feature: describe }
  DESCRIBE-05: { feature: describe }
  EXTRACT-01: { feature: extract }
  EXTRACT-02: { feature: extract }
  EXTRACT-03: { feature: extract }
  EXTRACT-04: { feature: extract }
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
- [DESCRIBE-01] {observed} `speckeeper describe` has a headless Claude Code agent document the project by itself, with the playbook as its task and `--focus <text>` added as what to pay particular attention to. Nobody is asked while it works: it is told to put what a person must settle into open questions. What it can reach is set by keeper.privacy#PRV-09.
- [DESCRIBE-02] {observed} `speckeeper describe --dry-run` prints how many files the agent could read, what is withheld and on which ground, what is not enforced and the exact command it would start, and starts nothing. Without approval or `--yes`, without Claude Code or without a subscription login, nothing starts either and no file changes.
- [DESCRIBE-03] {observed} A folder that is not a project yet is set up as `speckeeper init` would once the documentation job is approved, and what is shown for approval says so.
- [DESCRIBE-04] {observed} The documentation job is one run that holds the project's writing lock from start to end. Each write the agent makes through a tool is a run of its own under that lock, listed in the job's record, and spec files the agent edited directly are adopted when it ends. The job closes with the agent's own account, the documents, decisions and open questions there are, the advice that remains, what the agent was refused, and turns, tool calls and estimated cost.
- [DESCRIBE-05] {observed} When the documentation job is cancelled, reaches a limit or fails, what the agent had written by then is kept and adopted, and the run is recorded as cancelled or failed. An agent that cannot reach SpecKeeper's own server is stopped before it does anything, and a job that leaves errors for `speckeeper check` counts as failed.
- [EXTRACT-01] {observed} Experimental: `speckeeper extract <document>` works from prose to code. In one model request it derives the checkable claims in a document's prose and reports each as supported, contradicted with how the code differs, or not found in the code. Statements of intent, purpose or rationale are reported as not checkable. The command, its help and its report each say that it is experimental.
- [EXTRACT-02] {observed} Experimental: extract checks the model's answer mechanically. A claim whose quoted text is not in the document's prose counts for nothing. A supported or contradicted claim with no citation, or with one that is not in the lines sent, is reported as unverified. An existing rule the model says states or conflicts with a claim must be in force, or the reference is dropped.
- [EXTRACT-03] {observed} Experimental: extract changes no document and no evidence, with or without `--dry-run`, and leaves only a run record. Its report counts the rules, links and disputes a writing version would make, and lists the prose no claim reaches.
- [EXTRACT-04] {observed} Experimental: extract compares the prose with the files the document's paths cover, or surveys the project when it names none, within a size limit. Before sending it shows the prose sections, the files chosen and those left out with the reason, and waits for approval or `--yes`. `--offline` stops there.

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
- [DESCRIBE-01] `speckeeper describe --focus "the tags"` starts one agent whose task begins with the text of `speckeeper guide` and ends by naming the tags.
- [DESCRIBE-02] In a project with `.env`, an excluded private folder and an ignored build folder, the dry run lists each under its own ground and says that secrets inside readable files are not redacted. No run is recorded.
- [DESCRIBE-03] `speckeeper describe --yes` in a folder that holds only source code creates the project settings and then the documents.
- [DESCRIBE-04] An agent creates two documents, adds a rule and types another straight into a file: `speckeeper runs` shows the job, the runs of its tool calls and one adoption that gave the typed rule its ID.
- [DESCRIBE-05] Cancelled after the agent wrote app.architecture, the run shows as cancelled and app.architecture is still there.
- [EXTRACT-01] "A pause is at most 60 seconds long." is reported as contradicted, with the line that sets 30 seconds. "About 330 MB" is not found.
- [EXTRACT-02] A claim called supported whose quote is not on the cited lines shows as unverified with the reason. A claim quoting a sentence the document does not have is listed as not anchored.
- [EXTRACT-03] `speckeeper extract app.product --yes` says that writing is not built and that the run did what `--dry-run` does; specs and evidence are byte for byte as before.
- [EXTRACT-04] A document that covers `*.py` sends app.py and names big.py as left out for size. Without approval nothing is sent and the command fails.

## Rationale
The first run decides whether the tool gets a second one. It has to produce something worth reading without asking for review. Mechanical evidence checks remove the worst model failure, a confident rule about code that does not exist.
