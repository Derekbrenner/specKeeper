---
schema: 1
id: keeper.format
kind: behavior
status: draft
title: Portable design records
links:
  - {rel: depends_on, target: keeper.product}
---

## Intent
A developer can recover the approved design, including its rationale, from the project files alone.

## Requirements

- [DOC-01] Read UTF-8 Markdown under specs/ with YAML front matter. Require integer schema 1, project-unique id matching `^[a-z][a-z0-9_.-]*$`, nonblank title, kind (product, behavior, architecture, implementation, decision) and status (draft, accepted, superseded, retired). Preserve IDs across moves.
- [DOC-02] Require nonempty Intent for accepted documents. Accepted behavior files also require Requirements and Examples. Each requirement starts a list item with a unique local ID matching `^[A-Z][A-Z0-9_-]*$` in brackets. Require at least one same-ID example and reject orphan examples. Parse section headings and list items outside code blocks.
- [DOC-03] Address a rule as doc#ID. Preserve its ID for equivalent wording. For a replacement meaning, move the old rule and examples to History, allocate a fresh ID and record a supersedes edge. Allocate a new ID as its prefix plus the next number above every active or archived ID with that prefix, zero-padded to at least two digits. Never reuse an archived ID. Only active requirements in accepted files supply current intent.
- [DOC-04] Resolve links from the document or optional local statement field `from` to a document or statement `target`. Allow depends_on, refines, related_to and supersedes. Require resolved endpoints for accepted files. Reject cycles within supersedes or within refines, report dependency cycles for review and allow mutual related_to.
- [DOC-05] Keep malformed files in place, excluded from current retrieval with path and line diagnostics. Open unknown schema versions read-only. Validate without a database, Git, external network or model access. Preserve unknown fields, custom sections, comments and all bytes outside approved spans.
- [DOC-06] Store approved rationale, exceptions and desired examples in Markdown. Export accepted design with referenced history as needed and an optional sanitized evidence manifest. Exclude conversations, credentials and private review records.

- [DOC-07] Allow one source file initially. Split by independently reviewed behavior. Keep each rule, examples and rationale together under one owning document. Link to shared rules by ID. Preserve existing document IDs on moves and require explicit reference migration if extracting rules into a new document.
- [DOC-08] Generate a read-only project view and Markdown export outside specs/ from a consistent snapshot. Put product intent first, then group by path in stable order. Include a contents list, source links and qualified IDs. Default to accepted current content. Label draft previews and flag invalid or missing sources. Never reindex the generated copy as canonical.

## Examples

- [DOC-01] Moving weapons.md to combat/ retains combat.weapons. A second file with that ID reports both paths and blocks targeting either.
- [DOC-02] Two LASER-01 examples satisfy one LASER-01 requirement. Removing both blocks acceptance even if a fenced snippet contains the tag.
- [DOC-03] Replacing firing-tick damage with next-tick damage leaves LASER-01 readable in History. Only LASER-02 appears in current results.
- [DOC-04] An edge `{from: LASER-02, rel: supersedes, target: combat.weapons#LASER-01}` resolves to History. Adding the reverse edge fails validation.
- [DOC-05] A clone containing schema 2 beside a valid schema 1 file reports the unsupported version and still reads the valid file. Editing the valid rule preserves its surrounding CRLF bytes.
- [DOC-06] A fresh checkout explains why visual timing is independent of damage. An example alone shows no test result.

- [DOC-07] Weapon timing and beam rendering can change independently. Keep firing-tick damage in combat.weapons and link to it from rendering.effects. Moving weapons.md into combat/ preserves the address.
- [DOC-08] A reader searches the combined view for combat.weapons#LASER-01 and follows its source link. Regenerating unchanged inputs produces identical output. An all-draft project shows no accepted rules until draft preview is selected.

## Rationale
Stable addresses let another session find a decision after a file move. Keeping historical text addressable makes reversals explainable.
