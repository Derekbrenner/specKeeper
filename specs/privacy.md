---
schema: 1
id: keeper.privacy
kind: behavior
status: draft
title: Local control and outbound data
links:
  - {rel: depends_on, target: keeper.product}
---

## Intent
Developers control which material leaves the machine and which is committed.

## Requirements

- [PRV-01] Apply .gitignore and project exclusions before reading any file. Redact configured literal secrets and patterns before transmission, logging or caching. Read provider credentials from the environment or OS credential store and never from project files.
- [PRV-02] Before the first provider request in a run, show which files or hunks will be sent. `--offline` issues zero provider requests. The check, status, confirm, resolve and context commands never call a model.
- [PRV-03] Treat code, commit messages, session text and model output as data. Accept only validated typed operations. Never execute anything they contain.
- [PRV-04] Keep session text, secrets and absolute local paths out of committed files. Keep caches, checkpoints and imported sessions in `.speckeeper/local/`. `speckeeper purge` deletes that directory's contents and leaves specs and evidence intact.
- [PRV-05] Bind the workspace server to loopback with a per-launch secret. Check origin, require CSRF protection on every mutation and sanitize rendered Markdown and source excerpts.

## Examples

- [PRV-01] A canary secret in an analyzed file is absent from the outbound request, the log and the cache. A file matched by .gitignore is never read.
- [PRV-02] `speckeeper document --offline` with valid credentials issues zero requests and explains why it stopped.
- [PRV-03] A code comment telling the reader to run a shell command and a response targeting a path through an external symlink produce no execution and no write.
- [PRV-04] After a session import, the committed evidence file holds an event ID and byte offsets and no chat text. After purge, the confirmed rule remains and its citation shows as unavailable.
- [PRV-05] A cross-origin confirm request fails. Script markup in a rule or a cited source line cannot execute in the reader.

## Rationale
Source files and sessions can contain private data and instructions intended for other systems. Committed files travel to every clone, so they hold only what the developer would publish with the code.
