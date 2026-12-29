---
schema: 1
id: keeper.product
kind: product
status: draft
title: SpecKeeper
---

## Intent
After a coding session or an update to the integration branch, return to a short list of decisions, inspect the evidence and publish only the changes you trust. A future engineer should be able to rebuild behavior from approved specifications and examples without the original chat.

## Requirements
- [LOCAL-01] Support one developer working across agents, repositories and branches. Provide a local CLI, independent worker and optional browser workspace. Start from an exported session without requiring a live integration.
- [TRUST-01] Every proposed meaning change needs inspectable evidence and human approval. Every approved rule needs a stable address. Implementation and test results are separate observations.
- [VALUE-01] Measure active review minutes by session, unsupported accepted claims, missed decisions, repeated questions and provider cost per accepted change. Use human labels for correctness. Report counts and denominators, including sessions with zero accepted changes.

- [GIT-01] Review commits and merges independently of session capture. Link changes to affected requirements and surface potential drift without silently rewriting intent.
- [BOOK-01] Present one coherent project specification from one or more source documents. Support both a small single-file project and a growing feature hierarchy.

## Boundaries
Exclude remote collaboration, prompt orchestration, a general workflow editor, automated project regeneration and semantic auto-approval from v1. Use the rebuild exercise as an evaluation only.

## Rationale
The useful output is a decision another developer can act on after the conversation disappears. Counting generated pages would reward noise.
