---
schema: 1
id: keeper.privacy
kind: behavior
status: draft
title: Local control and outbound data
paths:
  - src/redact/**
  - src/model/outbound.ts
  - src/model/claude.ts
  - src/server/security.ts
  - src/runs/scrub.ts
  - src/runs/purge.ts
links:
  - {rel: depends_on, target: keeper.product}
---

## Intent
Developers control which material leaves the machine and which is committed.

## Requirements

- [PRV-02] Before the first provider request in a run, show which files or hunks will be sent. `--offline` issues zero provider requests. The check, status, confirm, resolve and context commands never call a model.
- [PRV-03] Treat code, commit messages, session text and model output as data. Accept only validated typed operations. Never execute anything they contain.
- [PRV-04] Keep session text, secrets and absolute local paths out of committed files. Keep caches, checkpoints and imported sessions in `.speckeeper/local/`. `speckeeper purge` deletes that directory's contents and leaves specs and evidence intact.
- [PRV-06] Apply .gitignore and project exclusions before reading any file. Redact configured literal secrets and patterns before transmission, logging or caching. Hold no provider credential: requests go out under the developer's own Claude Code login. Project settings have no place for a credential, and an unknown setting is an error.
- [PRV-07] Bind the workspace server to loopback. Keep one secret per installation, outside every project and readable only by its owner. `serve` hands it to the browser once, in the link it opens, and the browser keeps it as a long-lived cookie, so the same browser stays let in across restarts until the secret is rotated. Check Host and Origin, require the cookie and CSRF protection on every mutation and sanitize rendered Markdown and source excerpts.
- [PRV-09] Send model requests through headless Claude Code on the developer's own subscription. Before the first request of a run, check that login and stop with what to do when Claude Code is missing, signed out or would bill an API account. Pass only a short allowlist of environment variables, so an API key in the environment is never used. A run that analyzes chosen files gives the model no tools and no access to the project directory. The headless documentation job gives the model the project: it reads the project's files itself, apart from excluded, ignored and secret-looking ones, and writes only spec documents, with no shell, no network tool and no server but SpecKeeper's own. Before that job starts, say what the model will be able to read and wait for approval. Record the provider with each run and report cost as an estimate at list price, never as a bill.

## Examples

- [PRV-02] `speckeeper document --offline` with valid credentials issues zero requests and explains why it stopped.
- [PRV-03] A code comment telling the reader to run a shell command and a response targeting a path through an external symlink produce no execution and no write.
- [PRV-04] After a session import, the committed evidence file holds an event ID and byte offsets and no chat text. After purge, the confirmed rule remains and its citation shows as unavailable.
- [PRV-06] A canary secret in an analyzed file is absent from the outbound request, the run record and the cache. A file matched by .gitignore is never read. `api_key = "..."` under `[model]` in project.toml stops the command with an error naming the key.
- [PRV-07] A cross-origin confirm request fails, and so does one without the cookie. After the server restarts the same browser needs no new link; after `serve --rotate-secret` it does. Script markup in a rule or a cited source line cannot execute in the reader.
- [PRV-09] With Claude Code signed out, `speckeeper document src/combat --yes` sends nothing, changes no spec file and names `claude auth login`. With `ANTHROPIC_API_KEY` set, the run stays on the subscription and says the variable was ignored. `speckeeper describe` lists what the agent can read and starts only after approval; during the run a read of `.env` and a write to `src/main.ts` are both refused.

## Rationale
Source files and sessions can contain private data and instructions intended for other systems. Committed files travel to every clone, so they hold only what the developer would publish with the code.

## History
- [PRV-01] {superseded PRV-06} Apply .gitignore and project exclusions before reading any file. Redact configured literal secrets and patterns before transmission, logging or caching. Read provider credentials from the environment or OS credential store and never from project files.
- [PRV-01] A canary secret in an analyzed file is absent from the outbound request, the log and the cache. A file matched by .gitignore is never read.
- [PRV-05] {superseded PRV-07} Bind the workspace server to loopback with a per-launch secret. Check origin, require CSRF protection on every mutation and sanitize rendered Markdown and source excerpts.
- [PRV-05] A cross-origin confirm request fails. Script markup in a rule or a cited source line cannot execute in the reader.
- [PRV-08] {superseded PRV-09} Send model requests through headless Claude Code on the developer's own subscription. Before the first request of a run, check that login and stop with what to do when Claude Code is missing, signed out or would bill an API account. Give the model no tools, no access to the project directory and only a short allowlist of environment variables, so an API key in the environment is never used. Record the provider with each run and report cost as an estimate at list price, never as a bill.
- [PRV-08] With Claude Code signed out, `speckeeper document src/combat --yes` sends nothing, changes no spec file and names `claude auth login`. With `ANTHROPIC_API_KEY` set, the run stays on the subscription and says the variable was ignored.
