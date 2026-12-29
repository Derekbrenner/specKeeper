---
schema: 1
id: keeper.privacy
kind: behavior
status: draft
title: Local control and data lifecycle
links:
  - {rel: depends_on, target: keeper.product}
---

## Intent
Developers control which material is retained, transmitted and displayed.

## Requirements

- [PRV-01] Default to local processing with tool payloads excluded. Redact configured secrets before persistence, logging, indexing or transmission. Keep credentials in the OS credential store. Require explicit user configuration and outbound preview before external processing. Offline mode overrides provider settings.
- [PRV-02] Treat source and model text as data. Accept only validated typed operations. Never execute commands from a transcript. Restrict file mutations to approved spec roots and reject escaping paths or symlinks, including during undo and recovery.
- [PRV-03] Bind optional HTTP service to loopback with a per-launch secret, check origin, require CSRF protection on mutations and sanitize rendered Markdown.
- [PRV-04] Offer per-source retention and purge. Remove excerpts, claims, derived indexes, caches, pending payloads and recoverable private copies. Invalidate in-flight results. Retain approved text and minimal non-content audit metadata. Mark removed evidence expired. Resolve pending writes before deleting recovery data.

## Examples

- [PRV-01] A canary secret is absent from the database, logs, preview, index and outbound fixture. An offline run with valid credentials issues zero provider requests.
- [PRV-02] A message requesting a shell command and a patch through an external symlink produce no command execution or external write.
- [PRV-03] A cross-origin apply request fails. Script markup in a citation cannot execute in the reader.
- [PRV-04] After purge and restart a unique chat-only phrase cannot be searched or restored by a late worker. The accepted requirement remains readable and its citation shows expired.

## Rationale
Sessions and repository files can contain private data and instructions intended for other systems.
