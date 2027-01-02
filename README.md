# SpecKeeper

**A specification that stays true to your code, and tells you which parts a person actually decided.**

Code shows what a program does. It cannot show which behavior was chosen and which is an accident. Specs are meant to hold that difference, but they go stale the week after they are written, and a spec written by a model reads as confidently about a bug as about a design decision.

SpecKeeper keeps a Markdown spec beside your code. A model does the writing. Every rule carries a label that says how far to trust it, and cites the lines of code that back it. When a commit contradicts something a person decided, you are asked one question: is this change intended, or is it a regression?

It runs on your machine, as a CLI, a browser workspace and an MCP server for coding agents, all over the same files in your repository.

## What a spec looks like

```markdown
## Requirements
- [HIT-01] {observed} A shot that misses deals no damage.
- [LASER-01] A laser hit applies its damage on the tick it is fired.
- [AUTOCANNON-01] {observed} An autocannon hit applies its damage three ticks after it is fired.

## Examples
- [LASER-01] Given a laser hit on tick 42, target health drops by 10 on tick 42.
```

| Label | Meaning | Who can change it |
|---|---|---|
| **Observed** | What the code does today. Never counts as intent. | The model, on any run, with no review |
| **Confirmed** (no marker) | A person's decision | A person only |
| **Disputed** | The code now contradicts a confirmed rule | A person settles it |

Now someone commits a change that delays laser damage by a tick:

- If `LASER-01` was only **observed**, the rule is rewritten to match the code. Nobody is interrupted.
- If `LASER-01` was **confirmed**, it becomes **disputed**. The inbox shows the diff and the proposed wording, and you say *intended* (the rule is updated) or *regression* (the rule stands and the code is listed as broken).

Your review time goes only to the places where code and a human decision disagree.

## What it does

**Documents an existing codebase.** `speckeeper document src/combat` reads code and tests and writes observed rules with examples. Each rule cites a path, a line range and a quote, and the citation is checked against the file. A rule the model cannot back with real code is dropped.

**Follows your commits.** `speckeeper sync` reads the commits since the last run, rewrites observed rules and raises disputes on confirmed ones. With the workspace open it can do this automatically each time HEAD moves, within a daily spend limit.

**Keeps a work list.** Every rule has an implementation status, worked out from its citations each time it is read: *unimplemented*, *implemented*, *verified* (a named test exists) or *stale* (the cited code is gone). Add a requirement before its code exists and it shows up as work to do. Reword or remove a rule and the list shows what has to change and what has to go.

**Gives coding agents the rules before they write.** `speckeeper mcp` serves every tracked project over the Model Context Protocol. An agent reads the rules covering the files it is about to touch, sees what is left to build, records a requirement you asked for and cites the code that implements it.

**Keeps the decisions yours.** No agent tool can confirm an observed rule, reword or remove a confirmed one, or settle a dispute. Whatever an agent adds is recorded with the tool and client that added it, so you can list it afterwards.

**Takes a request to finished code.** Two agent skills ship with it. `spec-plan` turns a request into agreed rules and a dated plan in `plans/`. `spec-build` builds the plan slice by slice and cites each rule as its tests pass. The workspace shows every plan with its progress, computed live from the rules it names.

**Survives refactoring.** Renaming a variable makes a citation stale without changing behavior. `speckeeper renew` has a small model check whether the code still does what the rule says, and renews the citation only when it does. A rule that is still stale afterwards is one worth looking at.

**Uses coding sessions as evidence.** `speckeeper session` attaches an exported coding session to the commits it led to. It confirms observed rules you stated outright and proposes rationale. A session alone never adds a rule: a commit is what survived, and most of a session is exploration.

**Shows its work.** Every run is recorded with what triggered it, the commit range, the model, the estimated cost and the exact diff it wrote. No change to a spec file is unattributed.

## The workspace

`speckeeper serve` opens the workspace in your browser, on this machine only.

- **Reader** — the spec by document, with labels visibly distinct, search, and each rule's cited source lines and history.
- **Inbox** — disputes, known regressions and rules worth confirming. Confirm, edit, reject or resolve, one at a time or in bulk.
- **Activity** — every run with its cost and diff. Running jobs show live progress and can be cancelled.
- **Plans** — each plan's slices with the present status of every rule.
- **Projects** — all your tracked projects, with their counts and open disputes.

By default only exceptions ask for attention. Switch a project to full review and every observed rule waits in the inbox until a person confirms or rejects it.

## Stays out of your way

- **No hooks, no approvals, no commits.** Changes land in the working tree for you to review with ordinary Git tools. Git is the undo.
- **No database, no service, no account.** State is Markdown in `specs/`, a committed evidence file per document, and local run records that are never committed.
- **You see what leaves the machine.** Before the first model request of a run, SpecKeeper shows which files or hunks will be sent. `.gitignore` and project exclusions apply before any file is read, and configured secrets are redacted. `--offline` sends nothing.
- **No API key.** Model requests go through headless [Claude Code](https://claude.com/claude-code) on your own subscription. SpecKeeper holds no credential and ignores an API key in the environment.
- **Most commands never call a model.** `check`, `status`, `confirm`, `resolve`, `context`, `requirements` and the MCP server work offline.
- **Code is data.** Source, commit messages and model output are never executed. The model returns typed operations that are validated before anything is written.

## Quick start

You need Node.js 22.18 or later, and Claude Code signed in for the commands that call a model.

```sh
git clone https://github.com/Derekbrenner/specKeeper.git
cd specKeeper
npm install
npm run build:web      # builds the workspace page, once
npm link               # puts `speckeeper` on your PATH
```

Then, in a project of your own:

```sh
speckeeper init                  # set up the folder, list it in the workspace and connect Claude Code
speckeeper document src/         # write observed rules from code; shows what will be sent first
speckeeper document --pick       # or let Opus choose the folders, from their names alone
speckeeper serve                 # read, confirm and review in the browser
speckeeper sync                  # after new commits: update the spec, raise disputes
```

Or have an agent document the whole project for you, following SpecKeeper's playbook:

```sh
speckeeper describe
```

Starting from nothing works too. Write Markdown by hand or with any agent, and `speckeeper check --fix` validates it and allocates rule IDs. Hand-written rules are confirmed.

### Connect a coding agent

`speckeeper init`, or adding a project in the workspace, connects Claude Code for you. It registers the MCP server for your user and links the `spec-plan` and `spec-build` skills into `~/.claude/skills`, so every repository has them. Run it again to repair a missing piece. It never replaces a server or skill of the same name that is not SpecKeeper's, and `--no-connect` leaves Claude Code alone. Restart open sessions to pick it up.

To register the server by hand:

```sh
claude mcp add --scope user speckeeper -- node /path/to/specKeeper/bin/speckeeper.js mcp
```

Registered once, the server works in every tracked project: the session's folder picks the default, and any call can name another.

### Add another project

```sh
speckeeper projects add ../my-copy   # set the folder up and list it in the workspace; no folder means this one
speckeeper projects add ../new-game --github   # no Git there yet? git init, first commit, private GitHub repository
```

The Add a project page offers the same for a folder without Git, ticked from the start. GitHub needs its `gh` tool, signed in. `--git` stops at the local commit.

`init`, `document`, `describe` and `copy` add the project they work on by themselves, and an agent can add one with the `add_project` tool. An open Projects page shows it within a few seconds.

## Commands

| | |
|---|---|
| **Start** | `init` · `document` · `describe` · `new` · `guide` |
| **Review** | `status` · `confirm` · `reject` · `resolve` · `review` |
| **Follow the code** | `sync` · `renew` · `session` · `runs` |
| **Requirements** | `requirements` · `add` · `reword` · `remove` · `implement` · `tag` · `plans` |
| **Write and reorganize** | `check` · `move` · `adopt` · `copy` · `book` |
| **Surfaces** | `serve` · `view` · `mcp` · `context` · `projects` |
| **Housekeeping** | `purge` |

`speckeeper help` describes each one. Every command accepts `--json`, and commands that write accept `--dry-run`.

## Status

SpecKeeper is version 0.7 and under active development. It is built for one developer working locally, and remote collaboration is out of scope for now.

It keeps its own specification: the documents under [specs/](specs/) are maintained with SpecKeeper, about 180 rules, most of them verified against a test.

Being built now:

- **Upkeep** — opt-in: follow the main branch unattended, and commit and push spec updates.
- **Test checks** — notice a test that no longer matches the rule it is cited for.

## Read more

| Document | What it answers |
|---|---|
| [Product](specs/product.md) | What it is for and what must stay true |
| [Format](specs/format.md) | How rules, labels and evidence are written in files |
| [Document](specs/document.md) | How a spec starts, from code or by hand |
| [Git](specs/git.md) | How the spec follows commits, and what a dispute is |
| [Requirements](specs/requirements.md) | Implementation status, the work list, tags and copy |
| [Workflow](specs/keeper/workflow.md) | From a request to a plan to finished code |
| [Agents](specs/agents.md) | What a coding agent can read and write, and what it cannot |
| [Workspace](specs/workspace.md) | What you see and do in the browser |
| [Privacy](specs/privacy.md) | What leaves the machine and how the local server is protected |
| [Decisions](specs/decisions.md) | The choices that shaped the build, with reasons |

The [complete specification](Project-spec.md) is one generated file for reading. Earlier design drafts are in [archive/](archive/).

## Development

```sh
npm test             # node --test, with recorded model responses: no provider requests
npm run typecheck
npm run dev          # server and web page with reload
```

Strict TypeScript run directly by Node.js, Zod at every input boundary, Fastify for the server, and React, Vite and Tailwind for the workspace. Five runtime dependencies.
