---
schema: 1
id: keeper.workspace
kind: behavior
status: draft
title: Workspace for seeing and reviewing
paths:
  - src/server/**
  - src/web/**
  - src/projects/**
  - src/viewer/**
links:
  - {rel: depends_on, target: keeper.review}
  - {rel: depends_on, target: keeper.apply}
  - {rel: depends_on, target: keeper.privacy}
  - {rel: depends_on, target: keeper.requirements}
rule_tags:
  UI-15: { feature: audit }
  UI-16: { feature: audit }
  UI-17: { feature: import }
  UI-18: { feature: subsections }
  UI-19: { feature: sizes }
  ONT-01: { feature: ontology }
  ONT-02: { feature: ontology }
  ONT-03: { feature: ontology }
  ONT-04: { feature: ontology }
  ONT-05: { feature: ontology }
---

## Intent
A developer can see what the tool is doing, what it changed and what is waiting for a decision, and can review as little or as much of the spec as they choose, without reading files or terminal output.

## Requirements

- [UI-01] `speckeeper serve` opens a local browser workspace over the same files the CLI uses, with no database. Every action in the workspace is also a CLI command and goes through the same validation and safe write. Refresh the view when files change on disk.
- [UI-02] Provide an inbox of items awaiting a decision: disputes, known regressions, rules worth confirming and hand-edited rules. In full review mode also list every observed rule. Show counts and filter by document, label and run.
- [UI-03] Show each item with its rule text, label, examples, the cited source lines read from the cited commit, covering tests and the run that produced it. Show a rewrite as before and after text. Show a dispute with its hunk and proposed replacement.
- [UI-04] Offer confirm, edit then confirm, reject and the three dispute resolutions on each item. Offer bulk confirm for a selection or a whole document. Provide keyboard shortcuts for next, confirm and reject.
- [UI-05] Provide an activity view of every run with command, trigger (manual or automatic), start time, duration, commit range, model, token count and cost, files written, rules added, rewritten and retired, disputes raised, evidence rejected and errors. Distinguish unknown cost from zero. Open a run to see the exact diff it wrote.
- [UI-06] Show a running job live with its current step and progress, and allow cancel. A cancelled run writes nothing further and is recorded as cancelled.
- [UI-07] Provide a reader that browses the spec by document with labels visibly distinct, searches rule text and IDs, and opens any rule to its evidence and the runs that touched it. Show per-document and project totals of confirmed, observed and disputed rules and list uncovered paths.
- [UI-08] Let the developer start document and sync from the workspace, with the same outbound preview and cost estimate as the CLI before anything is sent.
- [UI-09] Offer opt-in automatic sync while the workspace is running. Poll HEAD, run sync when it moves and record the run as automatic. Respect a daily spend limit and a pause control. Automatic sync never commits, and leaves a branch that upkeep follows to upkeep.
- [UI-10] One workspace serves every tracked project. Keep the list of tracked folders in a user-level registry outside any project, so no local path is ever committed. `speckeeper serve` in a project folder tracks it and opens it; anywhere else it opens the list of projects. When a workspace is already running, `serve` opens that one instead of starting a second. `speckeeper projects` lists the tracked projects with their rules by label and status and their open disputes.
- [UI-11] Let the developer add a project from the browser by choosing or typing a folder: set the folder up as `init` would, then track it. Before anything is written, show what would change in the folder and in the user's Claude Code setup, and let the developer leave Claude Code as it is. Dropping a project removes it from the list and changes nothing in its folder. Address every project by its registry ID, never by a path taken from a request. List a project whose folder is gone as missing and offer to drop it.
- [UI-12] Provide a requirements view of every rule with its label, implementation status, origin and tags, filtered and grouped by any of them. Offer add, cite implementing code, clear a citation, tag and copy to another folder there, each through the function its CLI command calls. Show how to connect a coding agent and what agents did recently.
- [UI-13] Offer an open terminal button on every page of a project that opens the system's terminal in that project's folder. Take the folder from the registry, never from the request, and run no command in the terminal. Where the workspace cannot open a terminal, leave the button out. When opening fails, say why.
- [UI-14] When a project has more than one folder of source, offer to have Opus map it into features to document, saying beside the button that only names and README headings are sent. Opening the page asks no model. Show each feature with its folders and its reason, and what was left out, and let the developer untick any feature or folder before starting. Choosing folders by hand stays possible.
- [UI-15] Offer an audit button on the overview of every project that has rules, which starts `speckeeper audit` in the background after showing what would be sent and the estimated cost, and needs no further answer.
- [UI-16] The page of an audit run shows documents and rules before and after, every correction with the old and new wording, its reason, the suggestions and open questions, and a button that undoes the audit while that is still possible.
- [UI-17] The import page of a project that has rules offers adding to the specification, chosen at first, and overwriting it; choosing to overwrite shows the warning with the counts, and the run starts only after the developer confirms the removal in a step of its own.
- [UI-18] The reader shows a document's rules under their sub-section headings, in file order, with each sub-section's prose above its rules, and lists the sub-sections in the document's contents.
- [UI-19] The reader shows the size of each document and of the whole project, broken down into rules, examples, prose, decisions and the rest, each as a count, characters and estimated tokens, with totals.
- [UI-20] A project gets on the list of tracked projects from the command line too. `speckeeper projects add [folder]` sets the folder up as adding it in the browser does, leaving Claude Code alone, and tracks it. `init`, `document`, `describe` and `copy` track the project they set up or write to, once the work is approved; a dry run or a declined run tracks nothing. When the list cannot be read or written these four warn and go on, and a damaged list is left as it is.
- [UI-21] For a folder without Git, the page that adds a project offers, ticked from the start, to make it a Git repository and to create a private GitHub repository for it. The first adds lines for secrets and installed packages to `.gitignore` and commits what is there, the project's set-up included; the second creates the repository through the developer's own `gh` login, always private, and pushes that commit. The page says what will be committed, added and sent before anything happens. A folder that is in a repository is never changed this way. A step that fails leaves the project tracked and says what is missing. `speckeeper projects add` does the same with `--git` or `--github`, and neither without them; the agent tool does neither.
- [ONT-01] The reader offers a World view alongside Documents that displays the project's concepts with their identity, stored state axes, derived properties, relations and cited code, the invariant rules referenced across the specification, and an actor-by-transition matrix drawn from the `Model` YAML.
- [ONT-02] Opening a concept shows its definition, aliases, code citations, a deterministic state-lifecycle strip drawn from the `Model` YAML `transitions` (marking transitions whose linked rules are disputed), and linked rules in their owning documents grouped into Invariants, Transitions and Mentioning Rules.
- [ONT-03] Document and rule views render resolved concept and actor mentions as interactive links to their anatomy pages and badge rules referenced as `invariants` or `transitions` in the `Model` YAML, and dispute items in the inbox name the affected concepts and invariant rules.
- [ONT-04] The overview and the World view of a project that has rules offer a button that starts `speckeeper domain` in the background after showing what would be sent and the estimated cost, labeled as building the domain model when the project has none and as refreshing it otherwise, and needing no further answer.
- [ONT-05] The reader draws the domain document's `Model` as the same concept cards, actors, invariants and actor-by-transition matrix the World view shows, in place of the YAML, which stays available folded beneath the drawing; a model that cannot be read is shown as written.

## Examples

- [UI-01] Confirming LASER-01 in the browser produces fixtures/document/expected-confirmed.md byte for byte, the same as the CLI. Editing weapons.md in an editor updates the open page.
- [UI-02] After the fixture document run, the inbox shows LASER-01 under worth confirming. Switching the project to full review mode lists all three observed rules.
- [UI-03] Opening LASER-01 shows lines 14 to 17 of src/combat/weapons.ts with the quoted line highlighted and the test name beside it.
- [UI-04] Selecting the three weapon rules and pressing bulk confirm removes three markers in one write. Rejecting AUTOCANNON-01 removes it and a rerun of document does not bring it back.
- [UI-05] The activity view lists the document run with three rules added and one evidence rejection for the fabricated response. A replayed run shows cost as unknown, not zero.
- [UI-06] Cancelling a document run across four documents after the second leaves two documents written and the run marked cancelled.
- [UI-07] The reader shows combat.weapons with one confirmed and two observed rules. Searching LASER-01 opens the rule and lists the run that added it.
- [UI-08] Starting document from the workspace shows two files and an estimated cost and sends nothing until approved.
- [UI-09] With automatic sync on, committing the fixture patch produces an automatic run and one dispute in the inbox within a polling interval. With the daily limit reached, the run is recorded as paused with the reason.
- [UI-10] With two projects tracked, confirming a rule in one changes no file and no count in the other. Running `serve` in a third project while the workspace is up opens that project in the same workspace.
- [UI-11] Adding a folder that holds only source code creates its project.toml and lists it with zero rules. With Claude Code not connected yet, the page names the server and the two skills it would add, with a box to leave them out. After the folder is renamed the list shows it as missing, and dropping it deletes no file.
- [UI-12] Adding "Shields absorb damage before health." in the browser gives the same file as `speckeeper add`. Filtering by origin agent lists OVERHEAT-01 with the tool that added it.
- [UI-13] With two projects tracked and the second one selected, pressing open terminal on macOS opens a Terminal window whose working directory is the second project's folder.
- [UI-14] Pressing the button in a project of 41 folders lists nine features ticked, each with its folders and a reason, and says what was left out. Unticking one leaves eight to document. Nothing is documented until the developer goes on.
- [UI-15] Pressing Audit the spec and approving the estimate starts the run; the developer closes the tab, comes back later and finds the specification corrected.
- [UI-16] The run shows 381 rules before and 226 after. Pressing undo puts the files back, and the button is gone.
- [UI-17] On godot's import page the developer picks Start over, reads that 6 documents and 56 rules will be removed, and has to press Remove and import before anything happens. Closing the dialog starts nothing.
- [UI-18] Opening combat.bombs shows BOMB-01, then the heading Blast shapes with its two sentences and SHAPE-01 to SHAPE-05 beneath it, and the sidebar lists Blast shapes under the document.
- [UI-19] The overview of a project says 213 rules, about 5,600 tokens of rule text, 5,000 of examples, 1,900 of prose and 1,900 of decisions, about 14,400 in all, and each document's page shows its own line.
- [ONT-01] Opening World in `speckeeper` shows `Requirement` with stored `label` and derived `status`, the referenced invariant rules from `keeper.product` and `keeper.format`, and the Actor-by-Transition matrix drawn from `keeper.domain`.
- [ONT-02] Opening `Requirement` draws `observed -> confirmed -> disputed` from `Model` `transitions` and lists its referenced invariants above its transition rules and other rules mentioning `Requirement`.
- [ONT-03] Clicking `Requirement` inside `MOVE-01` opens `Requirement`'s concept page, `DOC-03` carries an `Invariant` badge from `LocalId`, and a dispute on `DOC-03` names `LocalId` in the inbox.
- [ONT-04] On bomberman's overview the developer presses Build the domain model and approves the estimate, closes the tab, and later finds World showing `Bomb`, `Player` and `Arena`; no import ran and no rule changed.
- [ONT-05] Opening `game.domain` in bomberman shows ten concept cards and the matrix of twelve transitions, with the YAML behind a closed 'The model as written (YAML)' line and no empty Requirements section.
- [UI-20] In a copy of a tracked repository, `speckeeper document --pick` is approved: the copy appears on the open Projects page as a project of its own while the import is still running, and the original's entry is unchanged.
- [UI-21] Adding the folder threejs, which has no Git, with both boxes ticked leaves one commit without `.env` or `node_modules` and the private repository threejs under the developer's GitHub account holding it. When that name is taken, the repository is threejs-2.

## Rationale
Trust comes from seeing the work. A developer who can watch a run, open the lines behind a rule and approve with one key will review more than one who has to read diffs in a terminal. The workspace reads the same files as the CLI so that neither can drift from the other.
