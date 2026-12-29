---
schema: 1
id: keeper.product
kind: product
status: draft
title: SpecKeeper
---

## Intent
Keep a project's specification true to its code. The model does the writing. The developer decides only what the model cannot. A future engineer or agent can tell, for every rule, whether it records observed behavior or a human decision.

## Requirements
- [LOCAL-01] Support one developer through a local browser workspace and a CLI over the same files. The workspace is the main place to see activity and review. The core flows need no database, hook or network access beyond the configured model provider.
- [TRUST-01] Label every rule as observed, confirmed or disputed and keep its source. The model may write and rewrite observed rules without review. Only a human act creates or changes a confirmed rule. An observed rule describes behavior and never counts as intent.
- [ENTRY-01] Offer three independent starting points. Document an existing codebase. Write a new spec by hand or with any agent. Keep specs current from commits.
- [GIT-01] Treat commits as the primary evidence of change. Treat session transcripts as optional supporting evidence attached to commits. A session alone never adds a rule.
- [FLOW-01] Never block the developer. Install no hooks, require no approvals and make no commits. Write changes to the working tree for review with ordinary Git tools. Ask for attention only for disputes and a short confirmation list.
- [REVIEW-01] Let the developer choose how much to review. In exceptions mode, the default, only disputes and a short confirmation list ask for attention. In full review mode every observed rule waits in the inbox, and a fully reviewed spec has none left.
- [SEE-01] Record every run and show what it read, what it changed and what it cost. No change to a spec file is ever unattributed.
- [READ-01] Serve specs to coding agents. Given paths or a query, return the applicable rules with their labels.
- [BOOK-01] Present one coherent project specification from one or more source documents. Support both a small single-file project and a growing feature hierarchy.
- [VALUE-01] Measure the share of generated rules a human later rewrites or deletes, disputes per 100 commits and the share judged real, behavior changes missed in a labeled sample, minutes of attention per week and provider cost per commit. Report counts and denominators.

## Boundaries
Exclude remote collaboration, prompt orchestration, a login-time background service and a database from the first three gates. Exclude automated project regeneration. Use the rebuild exercise as an evaluation only.

## Rationale
Code shows what a program does. It cannot show which behavior was chosen and which is an accident. Labels keep that difference visible while letting the model do most of the writing. Review effort is the scarce resource, so it is spent only where code and a human decision disagree.
