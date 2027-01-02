---
schema: 1
id: keeper.product
kind: product
status: draft
title: SpecKeeper
paths:
  - README.md
  - bin/**
  - src/cli/main.ts
---

## Intent
Keep a project's specification true to its code. The model does the writing. The developer decides only what the model cannot. A future engineer or agent can tell, for every rule, whether it records observed behavior or a human decision.

## Requirements
- [ENTRY-01] Offer three independent starting points. Document an existing codebase. Write a new spec by hand or with any agent. Keep specs current from commits.
- [GIT-01] Treat commits as the primary evidence of change. Treat session transcripts as optional supporting evidence attached to commits. A session alone never adds a rule.
- [FLOW-01] Never block the developer. Install no hooks and require no approvals. Make no commits and write changes to the working tree for review with ordinary Git tools, except in upkeep: once a person has turned it on, it commits and pushes spec updates to the branch it follows. Ask for attention only for disputes and a short confirmation list.
- [REVIEW-01] Let the developer choose how much to review. In exceptions mode, the default, only disputes and a short confirmation list ask for attention. In full review mode every observed rule waits in the inbox, and a fully reviewed spec has none left.
- [SEE-01] Record every run and show what it read, what it changed and what it cost. No change to a spec file is ever unattributed.
- [READ-01] Serve specs to coding agents. Given paths or a query, return the applicable rules with their labels.
- [BOOK-01] Present one coherent project specification from one or more source documents. Support both a small single-file project and a growing feature hierarchy.
- [VALUE-01] Measure the share of generated rules a human later rewrites or deletes, disputes per 100 commits and the share judged real, behavior changes missed in a labeled sample, minutes of attention per week and provider cost per commit. Report counts and denominators.
- [TRUST-02] Label every rule as observed, confirmed or disputed and keep its source. The model may write and rewrite observed rules without review. Only a human act creates or changes a confirmed rule. An agent adding a requirement the person asked for counts as that person's act: the rule is confirmed at once, with no separate approval, and is recorded as entered by the agent, because the tool cannot check that the person asked. No agent tool confirms an observed rule, rewords or removes a confirmed one or settles a dispute. An observed rule describes behavior and never counts as intent.
- [LOCAL-02] Support one developer through a local browser workspace and a CLI over the same files. The workspace is the main place to see activity and review. The core flows need no database, hook or network access beyond the configured model provider. Upkeep, which is opt-in, also reaches the project's Git remote, and adding a folder without Git can create a private GitHub repository.

## Examples
- [ENTRY-01] `document src/combat` on an existing repository, a hand-written `[SHIELD]` rule passed through `check --fix`, and `sync` after a commit each work in a project that has never used the other two.
- [GIT-01] A session that matches the commit that added src/combat confirms LASER-01. A session that discusses shields, with no shield code committed, changes no file.
- [FLOW-01] After `document src/combat --yes`, HEAD is unchanged and nothing is staged. The new spec file shows in `git status` and no command waits for an approval.
- [REVIEW-01] After the fixture document run, exceptions mode lists LASER-01 as worth confirming and nothing else. Full review mode lists all three observed rules.
- [SEE-01] Confirming LASER-01 leaves one run record with its diff, and the rule's page in the workspace links to that run.
- [READ-01] `speckeeper context src/combat/weapons.ts`, and the agent tool `get_context` for the same path, return three rules, one marked confirmed and two observed.
- [BOOK-01] `speckeeper book` prints this project's documents as one text with the product intent first. A project with a single spec file prints that one document the same way.
- [TRUST-02] Asked for an overheat rule, an agent adds OVERHEAT-01 through `add_requirement`: it is confirmed, unimplemented and listed by `speckeeper requirements --origin agent`. The same agent has no tool that confirms observed AUTOCANNON-01.
- [LOCAL-02] Confirming LASER-01 from the CLI and from the browser gives the same file, byte for byte. `check`, `status`, `confirm` and `context` start no model and need no network.

## Boundaries
Exclude remote collaboration, prompt orchestration, a login-time background service and a database from the first three gates. Exclude automated project regeneration. Use the rebuild exercise as an evaluation only.

## How this specification is organized

| Document | Question it answers | Needed for a rebuild |
|---|---|---|
| keeper.product | What is it for, and what must stay true? | Yes |
| keeper.format | How are rules, labels, tags and evidence written in files? | Yes |
| keeper.document | How does a spec start, from code or by hand? | Yes |
| keeper.authoring | How are documents, rules and decisions written in bulk, moved and reconciled after direct edits? | Yes |
| keeper.git | How does the spec follow commits, and what is a dispute? | Yes |
| keeper.review | What asks for attention, and what does every command report? | Yes |
| keeper.requirements | What is left to build, who added each rule, how are rules tagged and copied? | Yes |
| keeper.workflow | How does a request become agreed rules, a plan and finished code, and how is a plan followed? | Yes |
| keeper.citations | How do citations stay true when code is refactored? | Yes |
| keeper.upkeep | How does the spec follow the main branch without being asked? | Yes |
| keeper.checks | How is a test noticed that no longer matches its rule? | Yes |
| keeper.agents | What can a coding agent read and write, and what can it not? | Yes |
| keeper.workspace | What does the developer see and do in the browser? | Yes |
| keeper.apply | How are files changed safely? | Yes |
| keeper.privacy | What leaves the machine, and how is the local server protected? | Yes |
| keeper.capture | How do coding sessions support commits? | Yes |
| keeper.decisions | Which choices shaped it and why, and what is undecided? | Read first |
| keeper.implementation | What exactly does today's version use? | Only to match it exactly |

To recreate the tool, read keeper.decisions, then the behavior documents in the order above, and choose any language, framework and interface technology that satisfy them. The command names, flags and file locations written in the behavior documents are part of the interface a user or agent depends on. Use keeper.implementation for a sensible default or for compatibility with the existing version. The open questions in keeper.decisions list behavior that may be accidental and rules the build does not meet yet.

A rebuild is complete when every example in the behavior documents holds.

## Rationale
Code shows what a program does. It cannot show which behavior was chosen and which is an accident. Labels keep that difference visible while letting the model do most of the writing. Review effort is the scarce resource, so it is spent only where code and a human decision disagree.

## History
- [TRUST-01] {superseded TRUST-02} Label every rule as observed, confirmed or disputed and keep its source. The model may write and rewrite observed rules without review. Only a human act creates or changes a confirmed rule. An observed rule describes behavior and never counts as intent.
- [LOCAL-01] {superseded LOCAL-02} Support one developer through a local browser workspace and a CLI over the same files. The workspace is the main place to see activity and review. The core flows need no database, hook or network access beyond the configured model provider. Upkeep, which is opt-in, also reaches the project's Git remote.
- [LOCAL-01] Confirming LASER-01 from the CLI and from the browser gives the same file, byte for byte. `check`, `status`, `confirm` and `context` start no model and need no network.
