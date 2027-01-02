---
schema: 1
id: keeper.apply
kind: behavior
status: draft
title: Safe file changes
paths:
  - src/write/**
  - src/edits/**
links:
  - {rel: depends_on, target: keeper.format}
  - {rel: depends_on, target: keeper.privacy}
rule_tags:
  APP-07: { feature: authoring }
---

## Intent
A developer can always see what the tool changed and undo it with Git.

## Requirements

- [APP-02] Edit by local span and place edits deterministically. An add appends the rule after the last item in Requirements and each example after the last item in Examples, copying the list marker and line ending of the preceding item. A rewrite replaces only the bytes of its own item. A move to History creates the section at the end of the document when absent. Identical inputs produce identical bytes.
- [APP-03] Validate the candidate document before writing. Write a sibling temporary file and rename it over the target. Reread the target immediately before the rename. If it changed, reapply the edit to the new bytes or skip the file and report it.
- [APP-04] Rely on Git for undo. Skip a spec file that has uncommitted changes and report it, unless `--allow-dirty` is given. Continue with other files. Without Git, show the diff and require confirmation or `--yes`.
- [APP-05] Allow one writing command per project through a lock file in `.speckeeper/local/`. Recover a lock whose process no longer exists.
- [APP-06] Write the Markdown before its evidence file. After an interruption, `speckeeper check` reports evidence that no longer matches and `--fix` repairs it from the Markdown.
- [APP-07] {observed} For an agent's tool calls, a spec file that still holds, byte for byte, what a SpecKeeper run last wrote to it does not count as having uncommitted changes, so calls in a row need no flag. Once a person has edited it, it is refused unless the call sets `allow_dirty`. What was last written is remembered on this machine only, and where that is not known the file counts as edited by a person.
- [APP-08] Write only under the spec root and `.speckeeper/`. Reject paths or symlinks that escape them. Never touch source code. Never stage or commit, with two exceptions: upkeep, once a person has turned it on, commits spec and evidence files from its own worktree and may fast-forward the developer's branch; and adding a folder without Git makes its first commit when that was asked for (keeper.workspace#UI-21).

## Examples

- [APP-02] Adding confirmed rule LASER-01 to fixtures/patch/before.md gives fixtures/patch/after.md byte for byte, including the hand-written comment. The same edit on a CRLF copy ends both new lines in CRLF.
- [APP-03] An editor saves the file between read and rename. The tool reapplies its edit to the saved bytes and loses neither change.
- [APP-04] With uncommitted edits in weapons.md, sync skips that file, updates the others and names the skipped file. `git checkout specs` restores every file the run changed.
- [APP-05] A second sync started during the first exits at once with the holder's process ID.
- [APP-06] Killing the process after the Markdown rename leaves a new rule without evidence. `check --fix` records it as hand origin and reports the repair.
- [APP-07] An agent creates app.links and adds rules to it twice without a commit. After a person types a note into the file, the next `write_document` is refused as uncommitted changes, and with `allow_dirty: true` it goes through and keeps the note.
- [APP-08] A model response naming `specs/../src/main.ts` as its target is rejected and nothing is written.

## Rationale
Every spec file lives in a repository, so Git already provides history, diff and undo. A separate journal would duplicate that and add recovery states to test.

## History
- [APP-01] {superseded APP-08} Write only under the spec root and `.speckeeper/`. Reject paths or symlinks that escape them. Never touch source code. Never stage or commit, except that upkeep, once a person has turned it on, commits spec and evidence files from its own worktree and may fast-forward the developer's branch.
- [APP-01] A model response naming `specs/../src/main.ts` as its target is rejected and nothing is written.
