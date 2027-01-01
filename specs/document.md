---
schema: 1
id: keeper.document
kind: behavior
status: draft
title: Documenting code and writing specs
paths: ["src/project/**", "src/connect/**", "src/pipeline/document.ts", "src/pipeline/survey.ts", "src/pipeline/plan.ts", "src/pipeline/match.ts", "src/model/**", "src/context/**", "src/describe/**", "src/pipeline/extract.ts", "src/pipeline/extract-anchor.ts"]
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
  CONNECT-01: { feature: connect }
  CONNECT-02: { feature: connect }
  CONNECT-03: { feature: connect }
  CONNECT-04: { feature: connect }
  CONNECT-05: { feature: connect }
  NEW-12: { feature: import }
  NEW-13: { feature: import }
  NEW-14: { feature: import }
  NEW-15: { feature: import }
  NEW-16: { feature: import }
  NEW-17: { feature: import }
  NEW-18: { feature: import }
  NEW-19: { feature: [import, audit] }
  NEW-20: { feature: import }
  NEW-21: { feature: import }
  NEW-22: { feature: import }
  NEW-23: { feature: import }
  NEW-24: { feature: import }
  NEW-25: { feature: import }
  NEW-26: { feature: import }
  NEW-27: { feature: subsections }
  ONT-01: { feature: ontology }
  ONT-02: { feature: ontology }
  ONT-03: { feature: ontology }
  ONT-04: { feature: ontology }
  ONT-05: { feature: ontology }
  ONT-06: { feature: ontology }
  ONT-07: { feature: ontology }
---

## Intent
A developer gets a useful first specification of existing code in one command, or writes a new one in any editor, without learning a workflow.

## Requirements

- [NEW-01] `speckeeper init` creates `.speckeeper/project.toml` with a project ID, spec root and exclusions, and adds `.speckeeper/local/` to .gitignore. It then connects Claude Code to SpecKeeper for this user, unless `--no-connect` is given. It works in a Git repository, an empty directory or a folder without Git.
- [NEW-02] `speckeeper document [paths]` surveys tracked files under the given paths after exclusions. It proposes feature documents with path globs. Before any file is sent, show the documents, file counts and estimated cost and wait for confirmation or `--yes`.
- [NEW-03] Ask the model for observable behavior only, never implementation narration or invented rationale. Each rule carries evidence as a path, line range and a quote found inside that range. Name covering tests where they exist and draw the example from one when possible. Ask for the rules a person would write to have the product built, each about one whole capability or mechanic and not about one detail of it. A limit on rules per document applies only when the developer sets one.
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
- [CONNECT-01] Connecting Claude Code registers SpecKeeper's MCP server once for the user and links the planning and building skills into the user's Claude Code skills, so that both work in every project, and names each thing it added; nothing about it is written into the project.
- [CONNECT-02] Connecting again adds only what is missing and leaves what is connected as it is.
- [CONNECT-03] A different server or skill under one of SpecKeeper's names, or Claude Code settings that cannot be read, are never overwritten: they are kept, and the person is told what is not connected and why.
- [CONNECT-04] `speckeeper init --dry-run` lists what would be connected, and neither it nor `--no-connect` changes the user's Claude Code setup.
- [CONNECT-05] When Claude Code is not found or cannot be connected, the project is set up all the same and the person is told what to do.
- [NEW-11] `speckeeper document --pick` has Opus map the project into the features a user would name, usually 8 to 15 in a large project and fewer in a small one, each with the folders and files that make it up and the tests that cover them. It is sent the names of the project's folders and files after exclusions and the headings of its README, and nothing else that is in them, once that is approved or with `--yes`. It says what the project is, why each feature was chosen and what was left out. Documenting the chosen features then shows its own preview and asks as usual.
- [NEW-12] Documenting mapped features writes one document per feature, covering all of that feature's folders and tests, instead of one document per folder.
- [NEW-13] Every request that documents a feature carries the project's whole feature list and what each kind of document is for, and asks for behavior that belongs to another feature to be left to that feature.
- [NEW-14] Exact values a person needs to run, configure or connect to the product, such as ports, setting names and file locations, go to the project's one implementation document, grouped by topic, whichever feature they were read in. Feature documents state the behavior without them, and internal limits and timings that nobody meets are left out of both.
- [NEW-15] A mapped feature is read whole before its document is written: its files go out in as many requests as they need, each keeping tests with the code they test and answered with findings that cite the code, and one last request sees all the findings and writes the document. No readable text file is left out for its size.
- [NEW-16] An import ends by saying how much of the chosen source was read and names every file that was not, with the reason, and the workspace shows the same on the run.
- [NEW-17] An import of mapped features leaves the project with one product document, which says what the product is for, what it does not do, how the specification is organized and when a rebuild is complete, and with a record of the few choices that shape it, giving a reason only where the project states one.
- [NEW-18] An import leaves out code the project did not write, licenses, asset metadata and test fixtures, and says so, unless the developer names them.
- [NEW-19] An import of mapped features finishes with an audit of the specification, included in the preview and estimate the developer approves, unless the developer leaves it out.
- [NEW-20] A mapped feature gets as many rules as it has requirements, with no number asked for. A rule states a product decision: what the person who wanted the product would tell the builder without being asked, however specific, with the numbers a person using it plans around. Before any rule is written, what that person might have asked for is listed and each wish is weighed as core or extra, and only a core wish gets a rule. A limit the user runs into, a guarantee about safety, privacy or permission, and a promise about the user's work are always core. A design detail the builder was free to settle, such as what a screen shows of a state the rules define, how things look, which key triggers a capability or how an automatic part goes about its job, is captured in no document, and neither is an engineering decision, such as a timeout, a retry, a tuning value, an input check or the handling of an error.
- [NEW-21] A rule written from findings carries the checked code and test citations of the findings it names, one that names no finding is dropped and reported, and one that states a number none of its findings has is dropped as well.
- [NEW-22] When the project already has a specification, an import offers two ways to go on: add to it, which keeps every rule there and writes only what is missing, or overwrite it, which removes the whole specification first; adding is what happens unless the developer chooses otherwise.
- [NEW-23] An overwriting import removes every document, rule, decision and record of a rejected rule the project has, confirmed rules and hand-written documents included, and then imports as into a project that never had a specification.
- [NEW-24] Before an overwriting import removes or sends anything it warns with the number of documents and rules that will be removed and how many of those rules a person confirmed, and waits for a yes of its own, apart from the approval of the cost; on the command line `--overwrite` together with `--yes` is that yes.
- [NEW-25] An overwriting import keeps a copy of everything it removed on the developer's machine, and one command puts the specification back as it was, whether the import finished or failed; putting back is refused as a whole when a spec file holds anything a person changed since the import.
- [NEW-26] An import that adds to a specification ends by saying how many rules it added, how many its closing audit merged, reworded, moved or removed, and how many it left as they were.
- [NEW-27] An import of a mapped feature groups its rules into sub-sections where the feature has distinct parts, and gives each sub-section a description of one or two sentences on what its rules have in common. A feature with only a few rules gets no sub-sections, and a description states no requirement of its own.
- [ONT-01] `speckeeper context` returns, ahead of the local rules matching the given paths or query, the domain concepts, actors and transitions those files or rules touch with the address of every invariant rule they reference, and with `--detail rules` the text of those rules, calling no model.
- [ONT-02] An import of mapped features writes the project's `domain` document `Model` YAML from verified code findings so feature documents use its canonical concept and actor names, and links `invariants` and `transitions` by address to rules in the documents that own them rather than moving feature rules into the domain document.
- [ONT-03] `speckeeper domain` writes or refreshes the `domain` document's `Model` YAML for a project that already has a specification, from its existing rules and the code lines they cite, without surveying the code again and without rewording, moving or removing any rule.
- [ONT-04] Before anything is sent, `speckeeper domain` shows the documents and cited lines it would send and the estimated cost and goes on with `--yes`, and `--dry-run` prints the `Model` it would write and writes nothing.
- [ONT-05] `speckeeper domain` checks every entry the model proposes before writing it, drops and reports one that points at a rule that does not exist or quotes code that is not there, and records the run with the entries it wrote and dropped.
- [ONT-06] `speckeeper world [names]` prints the same text as the agent tool `load_world`, with `--depth`, `--rules` and `--limit` as that tool has them and `--json` for the structured form, calling no model.
- [ONT-07] When SpecKeeper asks the model to build or update the domain model, it asks for a concept that itself causes transitions to be named among their actors, for only a rule that must hold whichever feature changes a concept to be listed as its invariant, and for only what a transition can change to be recorded as state.

## Examples

- [NEW-01] In a folder without Git, init succeeds and later commands report the revision as unknown. With `--no-connect` it writes the two project files and leaves Claude Code as it was.
- [NEW-02] `speckeeper document src/combat` lists one proposed document, two files and an estimated cost, then waits.
- [NEW-03] The LASER-01 rule cites src/combat/weapons.ts lines 14 to 17, quotes `target.health -= LASER_DAMAGE;` and names the test “laser damages on the firing tick”. No Rationale section is written. That a dropped item can be picked up, moved and put down again is one rule, and the colour of its outline is none.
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
- [CONNECT-01] After `speckeeper init` in one new folder, a Claude Code session started in any other folder has the SpecKeeper tools and both skills.
- [CONNECT-02] With the server registered and the skills not linked, `speckeeper init` in a project that is already set up links the two skills and says so. Run once more, it says that Claude Code is connected.
- [CONNECT-03] The user has a skill of their own named spec-plan: it stays byte for byte, init reports it and still links spec-build.
- [CONNECT-04] The dry run in a new folder names the MCP server, both skills and the files that would hold them, and none of them exists afterwards.
- [CONNECT-05] With the claude command not on the PATH, init sets up the project, exits zero and prints the command that registers the server.
- [NEW-11] In a shop with src/cart, src/checkout, src/payment, test/checkout and vendor/lib, `speckeeper document --pick` asks to send the names and README headings, lists Cart (src/cart) and Checkout (src/checkout, src/payment, test/checkout) with a reason each and vendor/lib as left out, then shows the files of those two features and asks again.
- [NEW-12] Checkout is made of src/checkout, src/payment and test/checkout: one document covers the three, and test/checkout has no document of its own.
- [NEW-13] The request for Checkout names Cart among the other features, so the rule on how a cart total is rounded is written once, in the Cart document.
- [NEW-14] Four services each read their port from a setting: one rule of the implementation document lists the four ports and setting names, and no feature document names a port. That saves are gathered for 30 milliseconds is in no document.
- [NEW-15] A feature of 440 KB is read in four requests that come to 90 findings, and a fifth turns them into one document of 11 rules. A 140 KB README is sent in two parts.
- [NEW-16] The report says 214 of 216 files were read and names logo.png as binary and data.bin as too large.
- [NEW-17] After importing the shop, one document of kind product lists Cart and Checkout with the question each answers, and the choice of payment provider is recorded with the reason "Not recorded".
- [NEW-18] A vendored image decoder and a font license in public/ get no rules and are listed as left out. `speckeeper document public/decoder` documents the decoder.
- [NEW-19] The preview of an import lists the audit as its last step with its share of the estimate. With `--no-audit` the import ends after the last document.
- [NEW-20] Among 120 findings about placing copies of a building, that a copy can be moved, pinned and is still there after a restart are requirements and become rules. That a character can jump one block high but not two is a rule too. Which keys it walks with, the clock on the screen, how an opponent picks its target, the longest tag allowed, the time between two retries and the message for a refused connection are in no document.
- [NEW-21] A rule about saving copies names three findings and cites the code of those three. A rule that says 45 seconds where no finding does is not written, and the report says why.
- [NEW-22] godot has 56 observed rules: `speckeeper document --pick` adds to them, and `speckeeper document --pick --overwrite` starts over. In a project without a specification neither choice is shown.
- [NEW-23] After overwriting godot none of its six old documents is left, and a rule that was rejected last month may be written again.
- [NEW-24] In godot the warning says 6 documents and 56 rules will be removed, none of them confirmed. Answering no leaves every file as it was and sends nothing. In speckeeper it says 184 of the rules are confirmed.
- [NEW-25] godot is not a Git repository: the import fails after the third document, `speckeeper document --undo` restores the six old documents and their 56 rules byte for byte, and a second undo says there is nothing to undo.
- [NEW-26] Importing godot again over its 56 rules reports 9 added, 14 corrected by the audit and 42 left as they were.
- [NEW-27] A bombs feature of 14 rules is written as Placing bombs, Blast shapes and The stair bomb, each with one sentence above its rules. An opponents feature of 3 rules is written as a flat list.
- [ONT-01] `speckeeper context src/authoring/rules.ts` returns the `Requirement` and `LocalId` concepts from `keeper.domain` and `keeper.format#DOC-03` alongside `keeper.authoring`'s rules.
- [ONT-02] Importing a shop repository writes `shop.domain`'s `Model` YAML with `Cart`, `Order` and `Customer` citing their schemas and links `invariants` and `transitions` to the rules written in `shop.cart` and `shop.checkout`.
- [ONT-03] Bomberman has eight documents and no `domain` document: `speckeeper domain` writes `game.domain` with `Bomb`, `Player` and `Arena`, links `Bomb`'s `invariants` to rules in `game.bombs`, and every other spec file is byte for byte as before.
- [ONT-04] `speckeeper domain` on bomberman lists eight documents and an estimate and waits; with `--dry-run --yes` it prints the YAML, and every spec and evidence file is byte for byte as before.
- [ONT-05] The model links `Bomb` to `game.bombs#FUSE-09`, which does not exist: the link is dropped and named in the report, the rest of `Bomb` is written, and the run appears in the activity list.
- [ONT-06] `speckeeper world` in bomberman prints the outline of ten concepts, three actors and twelve transitions; `speckeeper world bomb --depth 1` prints `bomb` in full and its neighbours in outline, and a name the model does not have ends with an error that lists the names there are.
- [ONT-07] For a game in which a wisp can pick up a weapon, the transition pick-up-weapon names both player and wisp; a weapon's `always` list holds the rule that one holder has it at a time and not the rule about how far a pistol shoots; and an enemy being a trooper or a brute is said in its summary, not as a state axis.

## Rationale
The first run decides whether the tool gets a second one. It has to produce something worth reading without asking for review. Mechanical evidence checks remove the worst model failure, a confident rule about code that does not exist.
