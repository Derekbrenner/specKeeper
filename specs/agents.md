---
schema: 1
id: keeper.agents
kind: behavior
status: draft
title: Requirements for coding agents
paths:
  - src/mcp/**
links:
  - {rel: refines, target: keeper.product}
  - {rel: depends_on, target: keeper.requirements}
  - {rel: depends_on, target: keeper.privacy}
rule_tags:
  MCP-08: { feature: authoring }
  MCP-09: { feature: authoring }
  ONT-01: { feature: ontology }
  ONT-02: { feature: ontology }
  ONT-03: { feature: ontology }
  ONT-04: { feature: ontology }
  ONT-05: { feature: ontology }
---

## Intent
A coding agent working in any of the developer's projects can read the rules that cover the code it is about to change, see what is left to build, add a requirement the developer asked for and say which code implements a rule, each with one tool call. The decisions stay with the developer.

## Requirements

- [MCP-01] `speckeeper mcp` serves requirements to coding agents over the Model Context Protocol on standard input and output. It writes nothing but protocol messages to standard output, starts no model and executes nothing it is given.
- [MCP-02] Offer tools that read: list requirements, by default those not implemented yet; count them per tag; get one rule with its evidence; get the rules that cover given paths or match a text; and list the projects. Offer tools that write: add one requirement the person asked for, tag requirements, and cite the code and tests that implement a confirmed rule.
- [MCP-03] Every write goes through the same validation and safe write as its CLI command, is recorded as a run named after the tool with the client's name as it gave it, and commits nothing.
- [MCP-06] A write tool leaves alone a spec file that a person has edited and not committed, and says so, unless the call sets `allow_dirty`.
- [MCP-07] A tool's own failure comes back as a result the agent can read, with a kind and a message, and changes nothing. Only a failure of the protocol itself is a protocol error.
- [MCP-08] {observed} Beside the tools for single requirements, the server offers tools to write a specification. Four read: list the documents, read one in full, list the decisions and open questions, and check the specification. Six write: create a document or change its prose, add several requirements, move requirements, remove an empty document, record decisions and open questions, and adopt direct edits. What they do is in keeper.authoring.
- [MCP-09] {observed} On connecting, the server tells an agent to call `document_project` before documenting a project or restructuring its specification, and lists that tool first. It also offers one prompt of the same name that gives the playbook as a task, with an optional focus.
- [MCP-10] No tool confirms an observed rule, rewords or removes a rule in force, settles a dispute, clears a citation or drops a project from the list. Those stay the person's own acts.
- [MCP-11] Every tool acts on a default project: the one whose folder the server was started in, or the one named when it was started. Any call may name another tracked project by ID, name or path. Nothing is remembered between calls, and every result and error says which project it was. With `--only` the server serves the default project alone. Only `add_project` changes the registry of tracked projects.
- [MCP-12] `add_project` sets a folder up as `speckeeper init` would, without touching the Claude Code setup, and adds it to the tracked projects, so that an agent can take a fresh copy of a repository into the workspace by itself. Without a path it takes the session's project. It applies the same checks as adding a project in the browser, needs no approval, and is refused with `--only`.
- [ONT-01] `speckeeper mcp` offers `list_domain` and `record_domain` so agents can read and maintain the `domain` document's `Model` YAML without human-approval gates, and returns touched concepts, actors, transitions and the addresses of their invariant rules in `get_context` and `get_document`, calling no model.
- [ONT-02] `speckeeper mcp` offers `inspect_concept` (returning one concept or actor by name or alias with its YAML fields, citations and every invariant, transition and rule touching it) and `check_impact` (returning, for given concepts or actors, the referenced invariant rules, transitions and cited source ranges touching them, open disputes and unimplemented work), calling no model.
- [ONT-03] `speckeeper mcp` offers `load_world`, which returns the domain model as compact text made to be read into an agent's context: with no argument an outline of every concept, actor and transition, and with `focus` names and a `depth` the named entries in full with the entries within that many relations or transitions of them in outline, saying what it left out and about how many tokens the text is, calling no model.
- [ONT-04] `load_world` takes a size limit in tokens and, when the text would exceed it, shortens the entries farthest from the focus first, then drops rule text in favour of addresses, and says what it shortened.
- [ONT-05] `list_domain` and the domain part of `get_context` return each entry lean by default, with its name, kind, states, relations and the addresses of its rules, and give cited code, rule text and mentioning rules only when the call asks for that detail, so that neither is larger than the domain document it was read from.

## Examples

- [MCP-01] A client writes a `tools/list` request as one line on standard input and reads one line of JSON back. The server's note about which project it serves appears on standard error only.
- [MCP-02] With no arguments, `list_requirements` returns OVERHEAT-01 and SHIELD-01, the two rules that cite no code. `get_context` for src/combat/weapons.ts returns the three weapon rules with their labels.
- [MCP-03] `mark_implemented` on OVERHEAT-01 leaves its text and label unchanged and appears in `speckeeper runs` as mcp.mark_implemented, with nothing staged or committed.
- [MCP-06] With uncommitted edits in weapons.md, `add_requirement` for that document is refused as uncommitted changes and the file is as it was. With `allow_dirty: true` the rule is added.
- [MCP-07] `mark_implemented` with a quote that is not in the cited lines returns an error result naming the reference, and records nothing. A request for an unknown tool is a protocol error.
- [MCP-08] An agent that is only connected to the server documents a small project from nothing: five documents, cited rules and two decisions, with no spec file touched except by tool calls.
- [MCP-09] A person picks the prompt `document_project` with the focus "the tags": the agent is told to document the project now, following the playbook, with particular attention to the tags.
- [ONT-01] An agent calling `get_context` for `src/authoring/rules.ts` receives `Requirement`'s stored versus derived axes and the address of its invariant (`keeper.product#TRUST-02`) together with the file's rules, and can update `Model` via `record_domain`.
- [ONT-02] Calling `check_impact` with `concepts: ["local_id"]` returns `keeper.format#DOC-03`, the `move` and `allocate` transitions with their cited lines, and any unimplemented rules touching `LocalId`.
- [ONT-03] On bomberman `load_world` with no argument returns one short block per concept with its states, relations and invariant addresses and one line per transition, a fraction of the size of `list_domain` with all detail; with `focus: ["bomb"]` and `depth: 1` it gives `bomb` in full with the text of its invariant rules, outlines `match`, `player`, `block`, `blast` and `blast shape`, and names the four concepts it left out.
- [ONT-04] With `focus: ["player"]`, `depth: 2` and a limit of 1,500 tokens the text stays under the limit, `player` keeps its full entry, the entries two steps away become single lines, and the result names them as shortened.
- [ONT-05] For a model whose document is 25,000 characters `list_domain` returns less than 25,000 characters where it returned 106,000, and `get_context` for a file that 29 rules cite returns the domain part in under 20,000 characters where it returned 136,000; asking for detail brings the cited code and rule text back.
- [MCP-10] An agent that wants observed AUTOCANNON-01 confirmed finds no tool for it. `mark_implemented` on that rule is refused with the advice that the user confirms it first.
- [MCP-11] Registered once for all projects, a session in project A reads A's rules by default and B's with `project` set to B's ID. Started outside any project, a call without `project` fails with the list of tracked projects.
- [MCP-12] An agent copies a repository to ../game-copy and calls `add_project` with its path; the workspace's Projects page lists game-copy within seconds, and the agent passes the returned ID to the other tools.

## Tools

The names an agent sees. Each takes an optional `project`, except `list_projects` and `add_project`.

| Tool | Reads or writes | What it does |
|---|---|---|
| `list_requirements` | reads | Rules with address, label, status, text, examples and citations; unimplemented ones by default; paged |
| `summarize_requirements` | reads | Counts per value of a tag, by status and label |
| `get_requirement` | reads | One rule with its evidence |
| `get_context` | reads | The rules covering paths or matching a text, as `speckeeper context` prints them |
| `get_workflow` | reads | The text of the planning or the building skill, for a session that does not have it (keeper.workflow#SKILL-02) |
| `list_projects` | reads | Every tracked project with its state and totals, and which is the default |
| `add_project` | writes | Sets a folder up and adds it to the tracked projects (keeper.agents#MCP-12) |
| `add_requirement` | writes | One confirmed, unimplemented rule with its examples (keeper.requirements#REQ-05) |
| `tag_requirements` | writes | Sets or removes tags (keeper.requirements#REQ-10) |
| `list_plans` | reads | The plans in plans/ with status, date and how many of their rules are implemented, or one plan's slices with the status of each rule (keeper.workflow#VIEW-05) |
| `mark_implemented` | writes | Cites code and tests for a confirmed rule (keeper.requirements#REQ-02) |
| `document_project` | reads | The playbook and what the project has already (keeper.authoring#GUIDE-02) |
| `list_documents` | reads | Every document with its kind, paths, links, sections and rule counts |
| `get_document` | reads | One document in full: prose, rules and examples |
| `write_document` | writes | Creates a document or changes its prose (keeper.authoring#PROSE-01) |
| `remove_document` | writes | Deletes a document that has no rule left in force (keeper.authoring#PROSE-03) |
| `add_requirements` | writes | Several rules at once, observed from code or confirmed on request (keeper.authoring#BATCH-01) |
| `move_requirements` | writes | Moves rules to another document (keeper.authoring#MOVE-01) |
| `adopt_edits` | writes | Reconciles spec files that were edited directly (keeper.authoring#ADOPT-01) |
| `list_decisions` | reads | The recorded decisions and open questions |
| `record_decisions` | writes | Adds, updates or takes out decisions and open questions (keeper.authoring#DECIDE-01) |
| `list_domain` | reads | The project's concepts, actors and transitions with the addresses of their invariants; more on request (keeper.authoring#ONT-01) |
| `record_domain` | writes | Creates, updates, renames or removes domain concepts, actors and transitions (keeper.authoring#ONT-01) |
| `inspect_concept` | reads | One concept or actor by name or alias, with its fields, citations and every rule touching it (keeper.agents#ONT-02) |
| `check_impact` | reads | For given concepts or actors, the referenced invariant rules, transitions and cited code touching them, disputes and unimplemented work (keeper.agents#ONT-02) |
| `check_spec` | reads | Errors and notes of `speckeeper check`, and advice (keeper.authoring#ADVICE-01) |

## Rationale
An agent that can read the rules before it writes code breaks fewer of them, and one that can record a requested requirement keeps the spec ahead of the code. The label is the product's one trust signal, so everything that turns an observation into a decision, or takes a decision away, is kept out of an agent's reach. What an agent adds is recorded by tool and client so the developer can list it and review it afterwards.

## History
- [MCP-04] {superseded MCP-10} No tool confirms an observed rule, rewords or removes a rule in force, settles a dispute, clears a citation, sets a project up or tracks one. Those stay the person's own acts.
- [MCP-04] An agent that wants observed AUTOCANNON-01 confirmed finds no tool for it. `mark_implemented` on that rule is refused with the advice that the user confirms it first.
- [MCP-05] {superseded MCP-11} Every tool acts on a default project: the one whose folder the server was started in, or the one named when it was started. Any call may name another tracked project by ID, name or path. Nothing is remembered between calls, and every result and error says which project it was. With `--only` the server serves the default project alone. The server reads the registry of tracked projects and never changes it.
- [MCP-05] Registered once for all projects, a session in project A reads A's rules by default and B's with `project` set to B's ID. Started outside any project, a call without `project` fails with the list of tracked projects.
