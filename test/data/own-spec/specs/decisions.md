---
schema: 1
id: keeper.decisions
kind: decision
status: draft
title: Decisions and open questions
links:
  - {rel: related_to, target: keeper.product}
  - {rel: related_to, target: keeper.implementation}
---

## Intent
The few choices that shape this product and that a rebuilder would otherwise have to rediscover, each with why it was made and where to change it, followed by the questions nobody has decided yet. One entry per decision; exact values and rules are in the other documents.

## Decisions

### Model provider

- **Choice today:** Headless Claude Code (`claude -p`) on the developer's own Claude subscription. Not the Anthropic API, and no API key is ever used.
- **Why:** The owner chose it so that usage counts against the subscription they already have. It also means SpecKeeper holds no credential of its own.
- **Depends on it:** Cost is an estimate at list price and never a bill. Every model command needs Claude Code installed and signed in. The request is one process start, so there is no streaming and no partial answer.
- **Change it in:** The provider interface in src/model/provider.ts and its one live implementation, src/model/claude.ts. The flags and environment are listed in keeper.implementation under "Model invocation".
- **Rules:** keeper.privacy#PRV-08, keeper.privacy#PRV-06

README draft 0.8 proposed Claude through the Anthropic API. This replaced it during the build.

### Default model

- **Choice today:** `opus`, with a 600 second limit per request. A project names another under `[model]` in project.toml, and `--model` overrides it for one run.
- **Why:** Not recorded.
- **Depends on it:** The cost estimate shown before anything is sent, and how long a large document or commit range takes.
- **Change it in:** `DEFAULT_MODEL` and `DEFAULT_TIMEOUT_SECONDS` in src/project/config.ts.
- **Rules:** keeper.implementation#MODEL-01

### The model has no tools and no project

- **Choice today:** The model runs with every tool off, no MCP servers, no memory or project instructions, in an empty temporary directory, with an allowlisted environment. Everything it is to read is put in the prompt, and its answer is validated data.
- **Why:** Code, commit messages and sessions can contain instructions meant for other systems. A model that cannot act cannot be steered by them, and the outbound preview stays the complete list of what was sent.
- **Depends on it:** The outbound preview and its consent, redaction, the mechanical evidence check, and the size limit on what one request can cover.
- **Change it in:** `claudeArguments` and `claudeEnvironment` in src/model/claude.ts.
- **Rules:** keeper.privacy#PRV-03, keeper.privacy#PRV-08, keeper.privacy#PRV-02

### One workspace for many projects

- **Choice today:** One workspace application serves every tracked project. The list of tracked folders is a user-level registry outside any repository, and a project is added from the browser or by running `serve` in its folder.
- **Why:** The owner asked for it during the build. The registry holds absolute local paths, which must never be committed, and a request names a project only by its registry ID, so no request can point the server at a folder the developer did not add.
- **Depends on it:** The project list, every project route, the agent server's choice of project, and automatic sync's per-project settings.
- **Change it in:** src/server/registry.ts and src/server/projects.ts; read-only access for the CLI and the agent server is src/projects/index.ts. The folder is keeper.implementation#HOME-01.
- **Rules:** keeper.workspace#UI-10, keeper.workspace#UI-11, keeper.agents#MCP-05

### Where the workspace's secret lives

- **Choice today:** One secret per installation, in an owner-only file beside the registry. The browser receives it once in the link `serve` opens and keeps it as a cookie for a year. `serve --rotate-secret` replaces it.
- **Why:** The owner's choice, so that a browser let in once stays let in when the server restarts. It is deliberately wider than the per-launch secret first specified.
- **Depends on it:** Bookmarks keep working across restarts. Anyone who can read the file or the browser's cookie can act as the developer until the secret is rotated.
- **Change it in:** src/server/security.ts.
- **Rules:** keeper.privacy#PRV-07, keeper.implementation#SECRET-01, keeper.implementation#PORT-01

### A requirement an agent adds is confirmed

- **Choice today:** A requirement added through the agent tool is written as a confirmed rule at once, with no separate approval, and recorded as entered by the agent with the tool and client name.
- **Why:** The owner's choice: adding it at the developer's request is the developer's decision. The audit of 2026-12-28 recommended writing it as observed instead, because the tool cannot check that the developer asked; the owner kept it confirmed and relies on the record of origin.
- **Depends on it:** The meaning of the confirmed label, the origin filter, and the agent tool descriptions that say when to use it.
- **Change it in:** `addRequirement` in src/requirements/actions.ts and the `add_requirement` tool in src/mcp/tools.ts.
- **Rules:** keeper.product#TRUST-02, keeper.requirements#REQ-05, keeper.requirements#REQ-06, keeper.agents#MCP-04

### Implementation status is derived, and tests are never run

- **Choice today:** A rule's status is worked out from its evidence and the cited files on every read, and never stored in the Markdown. Verified means a named test exists, not that it passes.
- **Why:** Not recorded in so many words. A status worked out from the files cannot drift from them, and not running tests is in line with never executing project material (keeper.privacy#PRV-03).
- **Depends on it:** Every list of what is left to build, the project totals, and how sync treats rules that cite no code.
- **Change it in:** src/requirements/status.ts.
- **Rules:** keeper.requirements#REQ-01, keeper.requirements#REQ-03, keeper.requirements#REQ-07

### The agent protocol is written by hand

- **Choice today:** The MCP server implements the protocol itself over standard input and output instead of using the official SDK.
- **Why:** The server offers tools over stdio only and the current revision is stateless, so the transport is a few hundred lines. Written by hand it also serves the handshake of older clients, validates input with the schemas the rest of the tool uses and adds no dependency.
- **Depends on it:** Which protocol revisions are answered, and keeping up with new revisions by hand.
- **Change it in:** src/mcp/protocol.ts.
- **Rules:** keeper.agents#MCP-01, keeper.implementation#PROTO-01

### Stack

- **Choice today:** Strict TypeScript run directly by Node.js 22.18 or later, Zod at every input boundary, Fastify for the server, React, Vite and Tailwind for the page, five runtime dependencies and no database.
- **Why:** From README draft 0.8: one package and one CLI, the same stack as AssetForge, and schemas shared between server and browser. State is Markdown, a committed evidence file and local files, with Git as the undo, so a database has nothing to hold before gate 4.
- **Depends on it:** Installation needs only Node.js and `npm install`; the workspace page needs one build step.
- **Change it in:** package.json. The table is in keeper.implementation under "Technology".

## Open questions

### Uncommitted spec edits and a person's own commands

- **Question:** Should a person's own commands skip a spec file with uncommitted changes, as the rule says, or write to it, as they do?
- **Today:** Runs that write what a model proposed (document, sync, session) skip such a file unless `--allow-dirty` is given. A person's own commands (confirm, reject, resolve, add, implement, tag, copy, `check --fix`) accept the flag, ignore it and write. The audit recommends narrowing the rule; the owner has not ruled.
- **Rules:** keeper.apply#APP-04

### .gitignore in a folder without Git

- **Question:** Should .gitignore be applied by reading the file when there is no repository, or should the rule say it holds in a repository only?
- **Today:** Without a repository an ignored file is listed to be sent to the model.
- **Rules:** keeper.privacy#PRV-06

### Workspace actions with no CLI command

- **Question:** Should every workspace action have a CLI command, or should the rule name the exceptions?
- **Today:** Automatic sync's settings, cancelling another run, and adding or dropping a tracked project exist in the workspace only.
- **Rules:** keeper.workspace#UI-01, keeper.workspace#UI-11

### A rewrite as before and after text in the inbox

- **Question:** Build it, or drop it from the rule?
- **Today:** The inbox never shows a rewrite as before and after text. It is visible only as changed lines in the run's diff in Activity.
- **Rules:** keeper.workspace#UI-03

### Commands that change files without a run record

- **Question:** Should `init`, `review <mode>` and `purge` leave run records, and should `review <mode>` end with the summary and honor `--dry-run` with a diff?
- **Today:** None of the three leaves a record. `review <mode>` prints one sentence. Dry runs leave no record either, on purpose.
- **Rules:** keeper.review#REV-04, keeper.review#REV-07

### Bare counts of "verified"

- **Question:** Should summary lines that count verified rules say that the tests were not run?
- **Today:** Each rule reads "implemented, test created (not run)". The summary lines of `speckeeper requirements` and `speckeeper projects` print a bare count such as "2 verified".
- **Rules:** keeper.requirements#REQ-03, keeper.review#REV-05

### What a sync did not analyze

- **Question:** Should the checkpoint advance past rules the model did not report on and past binary files?
- **Today:** They are listed as not analyzed in the run, the run succeeds and the checkpoint advances, so that part of the range is never asked about again. Afterwards only the run record shows it, not `status`.
- **Rules:** keeper.git#GIT-08, keeper.git#GIT-07

### The value measures

- **Question:** Should the tool compute the five measures, or are they hand measurements at the delivery gates?
- **Today:** Nothing computes or reports them. The inputs are in run records, which `purge` deletes. The rule has no example for this reason.
- **Rules:** keeper.product#VALUE-01

### init writes .gitignore at the project root

- **Question:** Which rule gives way: writing only under the spec root and `.speckeeper/`, or `init` adding `.speckeeper/local/` to .gitignore?
- **Today:** `init` writes .gitignore at the project root. The two rules contradict each other as written.
- **Rules:** keeper.apply#APP-01, keeper.document#NEW-01

### Order of the rules worth confirming

- **Question:** Which comes first: untested rules, as the rule lists them, or rules the model flags as likely decisions?
- **Today:** Model-flagged rules first, then untested ones, then public interfaces.
- **Rules:** keeper.document#NEW-06

### The older read-only viewer

- **Question:** Keep `speckeeper view` beside the workspace's reader, and should it have the workspace's protection?
- **Today:** `view` serves the specs read-only on loopback with a Host check and no secret. No rule describes it.
- **Rules:** keeper.privacy#PRV-07

### The saved combined view

- **Question:** Should the project keep a saved copy of the combined view, and where?
- **Today:** `speckeeper book` prints to standard output and writes no file, because a copy under the spec root would be read as a document. In `sync`, a saved copy elsewhere shows under uncovered paths unless it is excluded.
- **Rules:** keeper.format#DOC-10, keeper.format#DOC-13
