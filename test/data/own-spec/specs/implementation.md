---
schema: 1
id: keeper.implementation
kind: implementation
status: draft
title: Current implementation (reference)
paths:
  - package.json
  - tsconfig.json
  - bin/**
links:
  - {rel: related_to, target: keeper.privacy}
  - {rel: related_to, target: keeper.workspace}
  - {rel: related_to, target: keeper.agents}
  - {rel: related_to, target: keeper.decisions}
---

## Intent
This document records the exact values and technology of today's version: defaults, ports, file locations, the flags Claude Code is started with and the protocol revisions spoken. A rebuild may change everything here as long as the behavior documents still hold. It matters for maintaining this version or staying compatible with it. Why each choice was made is in keeper.decisions.

## Requirements

- [MODEL-01] Without a setting, model requests use the model `opus` and wait at most 600 seconds each. `[model]` in project.toml sets `name` and `timeout_seconds`, and `--model` overrides the name for one run.
- [PORT-01] The workspace listens on 127.0.0.1 port 4747 unless `--port` names another. A page request addressed to `localhost` is sent on to the same path on `127.0.0.1`, the one origin the session cookie belongs to.
- [SECRET-01] The session cookie is named for the port, is HttpOnly and SameSite=Strict and lasts one year. `speckeeper serve --rotate-secret` replaces the installation's secret, which locks out every browser until `serve` opens it again.
- [HOME-01] The registry of projects, the secret and automatic sync's settings live in one user-level folder: `~/Library/Application Support/SpecKeeper` on macOS, `%APPDATA%\SpecKeeper` on Windows and `$XDG_CONFIG_HOME/speckeeper` or `~/.config/speckeeper` elsewhere. `SPECKEEPER_HOME` names another folder. `purge` never touches it. A registry file that cannot be read is moved aside under another name, never deleted.
- [PROTO-01] The MCP server answers protocol revision 2026-07-28 without a handshake and revisions 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05 after `initialize`. It refuses a message longer than 1 MiB without parsing it.

## Examples

- [MODEL-01] The run record of `speckeeper document src/combat --yes` in a fresh project names the model opus. With `--model sonnet` it names sonnet.
- [PORT-01] Opening http://localhost:4747/ lands on http://127.0.0.1:4747/, where the browser's cookie is. `speckeeper serve --port 5000` listens on 5000 instead.
- [SECRET-01] Two workspaces on ports 4747 and 5000 keep separate cookies, `speckeeper_session_4747` and `speckeeper_session_5000`. After `--rotate-secret` a request with the old cookie gets 401.
- [HOME-01] With `SPECKEEPER_HOME=/tmp/sk`, `speckeeper serve` in a project writes /tmp/sk/projects.json and /tmp/sk/secret and nothing under the default folder. After `speckeeper purge` both files are still there.
- [PROTO-01] A request that carries protocol version 2026-07-28 in its `_meta` is answered with no `initialize` before it. A client that opens with `initialize` for 2024-11-05 is served at that revision.

## Technology

| Concern | Choice |
|---|---|
| Language and runtime | Strict TypeScript on Node.js 22.18 or later, which runs the sources directly; no build step for the CLI |
| Package | One package, one executable, `bin/speckeeper.js`; version 0.7.0 |
| Runtime dependencies | fastify, mdast-util-from-markdown, smol-toml, yaml, zod. No database |
| Input boundaries | Zod 4 schemas for project.toml, front matter, evidence, run records, model responses, HTTP bodies and MCP tool input |
| Workspace server | Fastify, a thin layer over the functions the CLI calls |
| Workspace page | React, Vite and Tailwind, built with `npm run build:web`; request and response types shared with the server |
| Model | Headless Claude Code behind one provider interface, beside a replay provider for tests |
| MCP transport | Written by hand over stdio, one JSON-RPC message per line; no SDK |
| Tests | `node --test`, with recorded model responses |

## Model invocation

Each request starts `claude -p` once. The prompt goes to standard input and nothing from the project is among the arguments.

| Setting | Value |
|---|---|
| Output | `--output-format json` with `--json-schema` set to the response schema |
| Tools | `--tools ""`, `--disallowedTools "mcp__*"`, `--strict-mcp-config`, `--disable-slash-commands` |
| Isolation | `--restricted`, `--safe-mode`, `--no-session-persistence`; an empty temporary working directory; a PATH without the project, so a repository cannot supply the `claude` that runs |
| Turns | `--max-turns 4` |
| Environment passed on | HOME, USER, LOGNAME, SHELL, LANG, TERM, TZ, the temporary-directory and XDG variables, proxy and certificate variables, the Windows profile variables, `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_OAUTH_TOKEN`. Everything else is dropped |
| Environment set | `CLAUDE_CODE_DISABLE_ATTACHMENTS`, `CLAUDE_CODE_DISABLE_CLAUDE_MDS`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and `CLAUDE_CODE_SKIP_PROMPT_HISTORY`, each `1` |
| Login check | `claude auth status` before the first request; accepted when the login is a claude.ai subscription, or a token from `claude setup-token` in `CLAUDE_CODE_OAUTH_TOKEN` |
| Named as ignored | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_PROFILE`, `ANTHROPIC_FEDERATION_RULE_ID` and `CLAUDE_CODE_USE_*` |
| Limits | Prompt at most 10,000,000 bytes; at most 12 rules per document per run unless `--max-rules` says otherwise |
| Recorded as | Provider `claude-code`, cost basis `estimated` |
| Replay | `SPECKEEPER_REPLAY` set to the absolute path of a recorded response answers from that file and asks no model; recorded as provider `replay` |

## Files and locations

| Where | What | Committed |
|---|---|---|
| `specs/` (the spec root, set in project.toml) | Documents | Yes |
| `.speckeeper/project.toml` | Project ID, spec root, exclusions, review mode, `[model]`, `[redact]`, `[tags.<key>]` | Yes |
| `.speckeeper/evidence/<document id>.json` | Provenance, citations, who entered each rule, rejections | Yes |
| `.speckeeper/local/` | Run records under `runs/`, checkpoints, the lock, caches, imported sessions | No |
| User-level folder (HOME-01) | `projects.json`, `secret`, `automatic-sync.json`; the folder is owner-only and the files are mode 0600 | Never in a project |

Other values: automatic sync looks at HEAD every 10 seconds. `speckeeper init` excludes `**/node_modules/**`, `**/.env`, `**/.env.*`, `**/*.pem` and `**/*.key`. The older read-only `speckeeper view` listens on port 4517. An agent's run is named `mcp.<tool>`.

## Not yet specified

These exist in the code and are still being built. They are deliberately absent from the behavior documents until they settle: `speckeeper guide` and the documentation playbook, `speckeeper describe` (a headless documentation job), `speckeeper extract` (experimental), `speckeeper move`, `speckeeper adopt` (reconciling direct file edits), adding several requirements in one call, and the agent tools for writing documents and recording decisions and open questions.
