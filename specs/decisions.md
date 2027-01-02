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
- **Rules:** keeper.privacy#PRV-09, keeper.privacy#PRV-06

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
- **Rules:** keeper.privacy#PRV-03, keeper.privacy#PRV-09, keeper.privacy#PRV-02

### One workspace for many projects

- **Choice today:** One workspace application serves every tracked project. The list of tracked folders is a user-level registry outside any repository, and a project is added from the browser, by running `serve` in its folder, with `speckeeper projects add`, by an agent with `add_project`, or by the first `init`, `document`, `describe` or `copy` that works on it.
- **Why:** The owner asked for it during the build. The registry holds absolute local paths, which must never be committed, and a request names a project only by its registry ID, so no page request can point the server at a folder that was not added. Commands and agents add projects too because the owner often copies a repository to try the specification on it, and the copy should show up without a visit to the browser.
- **Depends on it:** The project list, every project route, the agent server's choice of project, and automatic sync's per-project settings.
- **Change it in:** src/server/registry.ts and src/server/projects.ts; reading for the CLI and the agent server is src/projects/index.ts, adding is src/projects/track.ts. The folder is keeper.implementation#HOME-01.
- **Rules:** keeper.workspace#UI-10, keeper.workspace#UI-11, keeper.workspace#UI-20, keeper.agents#MCP-11, keeper.agents#MCP-12

### A folder without Git goes to a private GitHub repository

- **Choice today:** The page that adds a project offers both steps ticked: `git init` with a first commit, and a private GitHub repository through the developer's own `gh` login. On the command line both are flags, and the agent tool has neither.
- **Why:** The owner asked for it to happen without extra work. The page shows what will be committed and sent before the button is pressed; a command and an agent show nothing first, so there it has to be asked for.
- **Depends on it:** Undo, revisions and ignored files, which all need Git. `gh` has to be installed and signed in for the GitHub half only.
- **Change it in:** src/repository/index.ts, and src/web/src/pages/AddProject.tsx for what is ticked.
- **Rules:** keeper.workspace#UI-21, keeper.apply#APP-08, keeper.product#LOCAL-02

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
- **Rules:** keeper.product#TRUST-02, keeper.requirements#REQ-05, keeper.requirements#REQ-06, keeper.agents#MCP-10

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

### Headless documentation job

- **Choice today:** `speckeeper describe` runs one Claude Code agent in the project folder with file reading, Markdown writing under the spec root and SpecKeeper's own tools, on `opus`, for at most 400 turns or 60 minutes.
- **Why:** Not recorded for the model and the 60 minutes. The code calls 400 turns enough for a project of some size, and says the agent, unlike `document` and `sync`, chooses what to read itself.
- **Depends on it:** What reaches the model: files the agent reads are not redacted, unlike in `document` and `sync`. How large a project one job can finish, and what it costs.
- **Change it in:** `DESCRIBE_MODEL`, `DESCRIBE_MAX_TURNS`, `DEFAULT_TIMEOUT_MS`, `SECRET_PATTERNS` and `describeArguments` in src/describe/index.ts.
- **Rules:** keeper.privacy#PRV-09, keeper.document#DESCRIBE-01, keeper.document#DESCRIBE-02, keeper.implementation#JOB-01

- File tools: Read, Glob and Grep for the project; Edit and Write for `*.md` under the spec root.
- One MCP server: this project's own, serving this project only.
- Never read: the project's exclusions, what Git ignores, files named like secrets, `.git/` and `.speckeeper/local/`. Never edited with file tools: `.speckeeper/`.
- Outside Git, and above 400 ignored entries, ignored files are not withheld; the text shown for approval says so.
- No shell, network tool, slash command, permission prompt or saved transcript.

### Documentation playbook

- **Choice today:** One Markdown text shipped with the tool tells an agent how to document a project.
- **Why:** Written once so that every way of starting an agent gives the same instructions. Kept short enough to act on: a test holds it under 1,700 words.
- **Depends on it:** The shape of every specification an agent writes, the advice of `check_spec`, and the task of `speckeeper describe`.
- **Change it in:** src/guide/playbook.md. The short pointer agents see on connecting is `PLAYBOOK_POINTER` in src/guide/index.ts.
- **Rules:** keeper.authoring#GUIDE-01

It must contain:

- which tool does what, and that evidence is never edited by hand;
- the steps from reading the code to `check_spec` and the report to the user;
- the documents: product, one behavior document per feature area, architecture, implementation, decisions;
- the level: a rule outside the implementation document would survive a rewrite in another language;
- how to record decisions and open questions;
- trust: what is read in code is observed, a README is a claim, only a person confirms;
- a short worked example.

### Upkeep audits main and pushes straight to it

- **Choice today:** Every code change that reaches the followed branch is audited after it lands, and spec updates are pushed to that branch as spec-only commits, with no pull request. This is the one exception to SpecKeeper never committing.
- **Why:** The owner sees it as documentation catching up with code, which needs no review step. Observed rules only describe what the code does, and a contradiction with a confirmed rule becomes a dispute instead of a rewrite.
- **Depends on it:** Observed rules change on main unreviewed. Local copies of main fall behind by upkeep's commits, so upkeep fast-forwards them when safe. A protected main has to allow the push.
- **Change it in:** `src/upkeep/run.ts` and `src/git/upkeep.ts`. The rules are in keeper.upkeep.
- **Rules:** keeper.upkeep#UPKEEP-01, keeper.upkeep#UPKEEP-04, keeper.upkeep#UPKEEP-08, keeper.product#FLOW-01, keeper.apply#APP-08

### Upkeep runs on the developer's machine first

- **Choice today:** Upkeep runs from the workspace, a local scheduler or by hand. Hosted CI is left for later, with the same command.
- **Why:** Hosted CI would need a Claude token stored as a secret, against the rule that SpecKeeper holds no credential. A late run loses nothing, because it covers everything since the last audit.
- **Depends on it:** Commits made while the machine is off are audited when it is next on.
- **Change it in:** `src/cli/upkeep.ts` and `src/server/upkeep.ts`. The rules are in keeper.upkeep.
- **Rules:** keeper.upkeep#UPKEEP-02, keeper.upkeep#UPKEEP-07, keeper.privacy#PRV-09

### The spec stays in Git with the code

- **Choice today:** The specification lives in the project's repository and moves with its branches.
- **Why:** A feature branch can hold the spec of the feature it builds, and merging brings code and spec together. Outside Git, branching, history, undo and matching spec to code versions would have to be rebuilt.
- **Depends on it:** Sync by commit range, Git as the undo, and occasional merge conflicts in spec files.
- **Change it in:** The whole design; there is no single place.
- **Rules:** keeper.product#GIT-01, keeper.apply#APP-04

### Plans live beside the spec, not in it

- **Choice today:** A plan is a dated Markdown file in plans/ at the project root. It names rules by address, and its progress is worked out from their status.
- **Why:** Everything in the spec folder claims to be true now and is served to agents as such. A plan is a snapshot that is allowed to go out of date, so it holds nothing that would mislead when it does.
- **Depends on it:** The Plans section of the workspace, the exclusion of plans/ from what runs read, and the fixed lines a plan needs: status, date, slices and their rules.
- **Change it in:** The template in .claude/skills/spec-plan/SKILL.md and the plan reader in src/plans/, together.
- **Rules:** keeper.workflow#DRAFT-02, keeper.workflow#DRAFT-03, keeper.workflow#VIEW-03

### Subagents share one checkout and cite their own rules

- **Choice today:** Subagents work on one branch in one checkout, side by side only when they edit different files. Each cites the rules of its slice; the main agent reviews, and only it changes rules, with the person's agreement.
- **Why:** It is how the owner works. Evidence files then need no merging, and the agent that wrote the code knows best which lines to cite. A citation proves only that a quote exists, so a second look stays necessary.
- **Depends on it:** Plans must list the files of each slice, and shared files must be given to one slice.
- **Change it in:** .claude/skills/spec-build/SKILL.md
- **Rules:** keeper.workflow#BUILD-02, keeper.workflow#BUILD-03

### Sonnet renews citations

- **Choice today:** Renewing a stale citation runs headless on Sonnet, apart from the project's own model setting. Doubtful cases stay stale; there is no second model.
- **Why:** The question is small, and the quote it answers with is checked mechanically, so the owner judged a larger model unnecessary.
- **Depends on it:** The cost of upkeep after refactoring, and how many stale rules are left for a person.
- **Change it in:** The default model in src/pipeline/renew.ts.
- **Rules:** keeper.citations#RENEW-05, keeper.citations#RENEW-04

### Upkeep commits without hooks and unsigned

- **Choice today:** No Git hook of the person or the project runs on anything upkeep does, and its commits are not signed.
- **Why:** Hooks expect an installed checkout and someone watching, and signing may ask for a passphrase and is the person's own word.
- **Depends on it:** A branch that requires signed commits refuses the push, and the commits stay due with that reason. Checks on the server still decide what the branch takes.
- **Change it in:** The settings in `openUpkeepGit` in `src/git/upkeep.ts`.
- **Rules:** keeper.upkeep#UPKEEP-04, keeper.upkeep#UPKEEP-05

### Upkeep pushes only onto the commit it audited

- **Choice today:** Each push names the commit the branch must still be at, with Git's lease option, and is refused otherwise. The pushed commit is always on top of that commit, so nothing is ever forced.
- **Why:** An ordinary push would succeed after somebody took commits off the branch during an audit, and would put them back, a removed secret included.
- **Depends on it:** A branch that moved in any direction is fetched and looked at again. One whose audited commit is gone is reported as a gap.
- **Change it in:** `pushCommit` in `src/git/upkeep.ts`.
- **Rules:** keeper.upkeep#UPKEEP-05

### A test is delimited without a parser

- **Choice today:** The lines of a named test are found by its name, brackets and indentation, in any language, and the whole file stands for it when that gives no certain answer.
- **Why:** SpecKeeper works with any language, and a parser for each would be a large dependency. A wrong guess must show a change too often, never too seldom.
- **Depends on it:** Changes outside the test, such as in a shared helper, are not noticed. Changing the method makes recorded comparisons need a recheck.
- **Change it in:** `src/checks/block.ts`.
- **Rules:** keeper.checks#CHECK-01, keeper.checks#CHECK-02

### Upkeep has a daily limit of its own

- **Choice today:** Upkeep may spend $5 a day at list price unless the person sets another limit, counted from its own runs and apart from automatic sync. Nothing goes to a model whose price is not known.
- **Why:** The two are separate consents, and a limit cannot be kept for a price nobody knows. With a subscription it caps work, not money.
- **Depends on it:** What is left stays due until the next day or a changed limit. Purging the run records also forgets what was spent that day.
- **Change it in:** `src/upkeep/spend.ts`, and the price table in `src/model/outbound.ts`.
- **Rules:** keeper.upkeep#UPKEEP-09, keeper.workspace#UI-09

### An audit corrects observed rules by itself

- **Choice today:** The audit merges, moves, rewords and removes observed rules without asking about each one. Confirmed and disputed rules are never touched. One command undoes the whole audit.
- **Why:** The owner asked on 2026-12-29 for an audit that fixes issues and runs headless. An import writes each feature by itself, so overlap is only visible once all documents are read together, and 381 rules are too many to settle one by one.
- **Depends on it:** The undo copy kept on this machine, the record that keeps a removed rule from being proposed again, and the last step of an import.
- **Change it in:** The audit's instructions and answer format, and the checks applied to its answer: src/model/audit.ts and src/pipeline/audit.ts.
- **Rules:** keeper.audit#AUDIT-01, keeper.audit#AUDIT-08, keeper.audit#AUDIT-10, keeper.product#TRUST-02

### Documents follow features, not folders

- **Choice today:** A model first maps folders, files and README headings into the features a user would name, and each feature becomes one document.
- **Why:** The import of web_space on 2026-12-29 made one document per folder: 36 documents and 381 rules, 27 documents at exactly the limit of 12, the same behavior described in several, no product document, and a third of the source under src not read.
- **Depends on it:** The number and names of documents, which code each covers, and so which rules sync looks at for a change.
- **Change it in:** The mapping request in src/model/pick.ts and the plan in src/pipeline/plan.ts.
- **Rules:** keeper.document#NEW-11, keeper.document#NEW-12, keeper.document#NEW-13

### Two ways to import over an existing specification

- **Choice today:** Add to it (the default: keep every rule, write what is missing, let the closing audit improve observed rules) or overwrite it (remove everything, confirmed rules and rejection records included, after a warning and a separate yes).
- **Why:** The developer wants a true clean slate for an old extraction such as godot's, and a non-destructive pass that checks whether anything was missed or can be improved. Decided by the user on 2026-12-29.
- **Depends on it:** The import preview, its warning, the copy kept for undo, and what the import page offers.
- **Change it in:** specs/document.md (the import rules) and specs/workspace.md (the import page).

### Sub-sections instead of a details section

- **Choice today:** Details that span several rules live as a short description under a level 3 sub-section heading inside Requirements. An import writes sub-sections with one or two sentences each and no separate details section.
- **Why:** The user chose this on 2026-12-29 as the middle ground: nesting and context without the import writing a body of unverified prose that would grow the specification again.
- **Depends on it:** The document format, the reader, where new rules are inserted, the import's writing request and the size readout's prose figure.
- **Change it in:** keeper.format DOC-14 and DOC-15, keeper.document NEW-27.
- **Rules:** keeper.format#DOC-14, keeper.format#DOC-15, keeper.document#NEW-27

### Size readout

- **Choice today:** Sizes are counted in characters per part (rule text, examples, prose, decisions, the rest) and tokens are characters divided by 4, always shown as estimates. History and the preamble count as the rest. The figures are part of the review model, so `status --json` and the workspace read the same ones.
- **Why:** The figures are for comparing two imports, not for billing, so a constant is enough; the inbox's review has to equal what `status --json` prints.
- **Depends on it:** The size lines of `speckeeper status`, the size table on the reader's overview and the size line on each document page.
- **Change it in:** `CHARACTERS_PER_TOKEN` and `documentSize` in src/documents/sizes.ts.
- **Rules:** keeper.format#SIZE-01, keeper.workspace#UI-19

### When an import writes sub-sections

- **Choice today:** A document that comes to fewer than 8 rules stays flat. A group becomes a sub-section only when at least 2 rules name it, it would not be the only sub-section, its name is plain words of at most 60 characters, and its description is one or two sentences of at most 400 characters with no number its rules' findings lack and none of a list of requiring words (must, never, always, at most, at least and the like). A group that fails is reported and its rules are written without a heading.
- **Why:** A description is prose without citations, so code holds it to what its rules' findings say; the word list is the only check that it states no requirement of its own, and a requirement phrased otherwise passes.
- **Depends on it:** What an import of a mapped feature writes under Requirements, and what its run reports as rejected.
- **Change it in:** `MIN_RULES_FOR_SUBSECTIONS` in src/model/schema.ts and `groupRules` with its constants in src/model/verify.ts; the prompt text in `grouping()` in src/model/findings.ts.
- **Rules:** keeper.document#NEW-27

### Application ontology in Markdown

- **Choice today:** At most one agent-managed Markdown document of kind `domain` holds a `## Model` fenced `yaml` block for machine-typed `concepts`, `actors` and `transitions` (with exact YAML AST line spans, checked code citations in `.speckeeper/evidence/` and zero human-approval gates), referencing `invariants` and transition `rules` in place by `doc#ID` so rules stay in `## Requirements` of the documents that own them without changing addresses.
- **Why:** Chosen by the owner on 2026-12-31 to get fast, deterministic YAML parsing and automated checks alongside readable Markdown, while avoiding a fuzzy 3-way rule classification, avoiding cross-document rule moves that break `doc#ID` references in plans and decisions, and never introducing human-only gates into an agent-managed specification.
- **Depends on it:** Document parsing and YAML AST validation, evidence citations for domain entries, context and sync candidate expansion, the playbook and both workflow skills, import and audit prompts, MCP domain and impact tools, and the Reader World view.
- **Change it in:** src/documents/, src/authoring/, src/context/, src/guide/playbook.md, .claude/skills/, src/model/, src/mcp/, and src/web/src/reader/.
- **Rules:** keeper.format#DOC-16, keeper.format#ONT-01, keeper.format#ONT-02, keeper.format#ONT-03, keeper.document#ONT-01, keeper.document#ONT-02, keeper.git#ONT-01, keeper.audit#ONT-01, keeper.authoring#ONT-01, keeper.authoring#ONT-02, keeper.authoring#ONT-03, keeper.agents#ONT-01, keeper.agents#ONT-02, keeper.workflow#ONT-01, keeper.workspace#ONT-01, keeper.workspace#ONT-02, keeper.workspace#ONT-03

### Import writes the domain model after the feature documents

- **Choice today:** An import of mapped features writes each feature document first, then sends one domain request over the finished rules and the domain findings, then rewords rules that use an alias.
- **Why:** Writing the model first means reading every feature before writing any, which loses whole documents and paid-for reads when an import is stopped; writing it last also lets the model point at real rule addresses.
- **Depends on it:** Naming consistency across feature documents comes from the mechanical rewording and the closing audit, not from the writing prompt.
- **Change it in:** documentCode in src/pipeline/document.ts
- **Rules:** keeper.document#ONT-02

### How rule text binds to concept names

- **Choice today:** A concept's or actor's name binds in any letter case and in its regular plural; a one-word alias binds only exactly as declared; [[Name]] always binds; inline code never does.
- **Why:** In the bomberman trial of 2026-12-31 the model named concepts Player, Bomb and Match while the rules wrote player 115 times, and the earlier exact-case rule bound almost nothing. Aliases stay strict because an audit rewords them.
- **Depends on it:** Links in the reader, the rules listed as mentioning a concept, impact queries and alias advice. A concept named with an everyday word such as Set binds wherever that word is written.
- **Change it in:** findMentions in src/documents/domain.ts
- **Rules:** keeper.format#ONT-03

### What sync treats as touched in the domain model

- **Choice today:** A concept or transition is touched only when a changed hunk reaches code the model cites for it; linked rules from other documents go out in one extra request; an entry that a confirmed or disputed rule governs is never removed or given other endpoints by sync.
- **Why:** In the bomberman trial a one-line change asked all six documents (six requests) because the hub concept player counted as touched by name, and sync removed a transition whose confirmed rule it had just disputed, which the audit then put back.
- **Depends on it:** The number of requests a sync sends and whether a disputed transition stays visible in the reader.
- **Change it in:** the domain parts of src/pipeline/sync.ts and keepGoverned in src/model/domain.ts
- **Rules:** keeper.git#ONT-01

### The domain model has no approval step

- **Choice today:** Concepts, actors and transitions carry no label and wait for nobody; agents and commands write them freely and every entry is checked mechanically (names, references, rule addresses, cited quotes).
- **Why:** The product does not create work for people; a person may look, but nothing waits for one.
- **Depends on it:** record_domain, speckeeper domain, import, sync and audit all write the model without a confirmation.
- **Change it in:** recordDomain in src/authoring/domain.ts
- **Rules:** keeper.format#ONT-02, keeper.authoring#ONT-01

### Forgiving rule addresses

- **Choice today:** A bare rule ID, or an address with the wrong or an unknown document, is taken as the only rule in force with that ID and the result names the address taken; an exact address of an archived rule still means that rule; an ID in force in several documents is refused with the candidates.
- **Why:** Agents kept naming the right ID under the wrong document and had whole calls refused; nothing is guessed when two rules could be meant. The strict `resolveAddress` stays for the checks, which must find dangling pointers.
- **Depends on it:** Every command and agent tool that takes one rule's address, and the pointers of decisions and the domain model.
- **Change it in:** `resolveRule` in src/documents/set.ts
- **Rules:** keeper.requirements#ADDR-01, keeper.requirements#ADDR-02, keeper.requirements#ADDR-03

### Rule numbers count across the project

- **Choice today:** A number allocated for a prefix comes after the highest any document used with it, worked out under the write lock; IDs that exist are not renumbered, an ID asked for by name is unaffected, and a moved rule keeps its ID unless the target used it. A document skipped in a write of several leaves a gap.
- **Why:** So that a new ID is unique in the project and can be given bare, without breaking the addresses plans and decisions already use.
- **Depends on it:** add, reword, check --fix, adopt, sync, document and resolve; audit still renumbers a moved rule per document.
- **Change it in:** `usedIds` in src/write/apply.ts and src/edits/apply.ts
- **Rules:** keeper.requirements#ADDR-04

### Whoever builds a rule may change it

- **Choice today:** A subagent may reword or add rules of its own slice and record decisions; a rule found wrong while building is changed in the spec before the code, recorded with its reason and reported at the end, and nobody is waited for. Removing a rule stays with the person.
- **Why:** The owner decided on 2027-01-01 that SpecKeeper is agent-managed and that subagents make the choices where they meet them; waiting for an answer stalled slices.
- **Depends on it:** The spec-build skill and its subagent brief; the main agent's slice review, which reads every such change.
- **Change it in:** .claude/skills/spec-build/SKILL.md
- **Rules:** keeper.workflow#BUILD-04, keeper.workflow#BUILD-10

### What a repaired citation records

- **Choice today:** All cited lines when the whole block moved unchanged, otherwise only the quote's lines; the commit becomes HEAD when every cited file is committed, otherwise unknown, and stays as it was while another quote of the same rule is still gone
- **Why:** The workspace shows cited lines as they were at the recorded commit, so lines and commit must belong together; the old commit is kept only while it is needed to look up a quote that is gone
- **Depends on it:** The code excerpts in the workspace, the files searched for a quote that is gone, and the removed change shown for a stale citation
- **Change it in:** src/requirements/repair.ts, planRepairs and wholeBlock
- **Rules:** keeper.citations#CITE-01, keeper.citations#CITE-02, keeper.citations#CITE-04

### Repair is a run of its own

- **Choice today:** The repair beside citing, adopting, renewing or check --fix is recorded as a separate run named repair (upkeep for upkeep's renewal), after the action itself is written, or before the model is asked; a failure is a note
- **Why:** A repair that cannot be written must not fail or undo the action it rides on
- **Depends on it:** The run list, and the keys repaired, ambiguous and repairNote of each result
- **Change it in:** src/requirements/repair.ts, repairBeside
- **Rules:** keeper.citations#CITE-03

### Where slice answers are kept

- **Choice today:** One committed file, `.speckeeper/slice-answers.json`, by the plan's file name and the slice's number, written as one run. A later answer replaces the earlier one; an answer given before the slice is fully cited counts once it is. A slice without a number is never asked about.
- **Why:** A plan's file stays a snapshot nobody writes to, and a clone has to know what was answered. The number is what a person and an agent both name a slice by.
- **Depends on it:** Renaming a plan's file or renumbering its slices detaches the answers. Two branches that both answer can conflict in the file; it is then named as unreadable and never written over.
- **Change it in:** `src/plans/answers.ts`
- **Rules:** keeper.workflow#BUILD-09, keeper.workflow#BUILD-07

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
- **Today:** Automatic sync's settings, cancelling another run, and dropping a tracked project exist in the workspace only.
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
- **Rules:** keeper.apply#APP-08, keeper.document#NEW-01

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

### The model of the documentation job

- **Question:** Should `speckeeper describe` follow the project's model setting like every other model command?
- **Today:** It uses `opus` unless `--model` is given and ignores `[model]` in project.toml.
- **Rules:** keeper.implementation#JOB-01, keeper.implementation#MODEL-01

### Whether extract should write

- **Question:** Should `speckeeper extract` become a command that writes rules, stay a report, or go?
- **Today:** It is an experiment that writes nothing. Writing would need a place in the format for a rule's link to the prose it came from, and for a dispute about a sentence instead of a rule.
- **Rules:** keeper.document#EXTRACT-03

### Rules that depend on other rules

- **Question:** Should a changed rule also trigger a recheck of rules that depend on it, or only of its own tests?
- **Today:** Documents can link to each other as depends_on, and a changed rule triggers nothing in linked documents. The recheck rules cover tests only.
- **Rules:** keeper.checks#CHECK-01, keeper.checks#CHECK-02

### What git checkout specs restores

- **Question:** Should the example of APP-04 name the evidence folder as well?
- **Today:** The example says that checking out the spec folder restores every file a run changed. A sync also changes the evidence files, which stay modified.
- **Rules:** keeper.apply#APP-04

### Writes without Git by adopt and by agents

- **Question:** Should adopting edits, and the tools an agent calls, show the diff and ask first in a folder without Git, as other commands do?
- **Today:** Both write without asking, and `speckeeper adopt` has no flag to say yes.
- **Rules:** keeper.apply#APP-04

### Redaction in the documentation job

- **Question:** Should the rule on redaction name the documentation job as an exception?
- **Today:** `speckeeper describe` lets an agent read files itself, so what it reads is not redacted, and it says so before it starts. With very many ignored files it does not withhold all of them.
- **Rules:** keeper.privacy#PRV-06

### Commands that end without the common summary

- **Question:** Should every writing command end with the same summary, and show its diff in a dry run?
- **Today:** adopt, renew, review and describe print reports of their own. A dry run of the first three shows no diff, and describe prints neither the summary nor a diff.
- **Rules:** keeper.review#REV-04

### Advice kept as a rule

- **Question:** Should the advice on when to split a document move to the playbook, leaving a rule only for what can be checked?
- **Today:** The rule asks authors to split by independently changing behavior, which no code can carry out, so it can never show as implemented.
- **Rules:** keeper.format#DOC-09

### Upkeep after the project's settings change

- **Question:** Should upkeep stop until the person agrees again when the exclusions, redactions or model in project.toml change, as automatic sync does?
- **Today:** It goes on with the settings the followed branch has. A teammate who removes an exclusion on main widens what is sent from this computer without anyone being asked.
- **Rules:** keeper.upkeep#UPKEEP-09

### Rejection records as cruft

- **Question:** Can records of rejected rules, and of rules an audit removed, pile up and hold back later imports or development without anyone seeing them, and should they expire, be listed, or be cleared by something short of an overwrite?
- **Today:** A rejected rule is never proposed again while the lines it cited are unchanged. An adding import keeps all of these records; only an overwriting import forgets them. Raised by the user on 2026-12-29 and set aside for now.

### Where an add goes in a flat document

- **Question:** Should a rule added without a place go after the last rule with its prefix in every document, as DOC-15 says, or only in documents that have sub-sections, so that APP-02's "after the last item in Requirements" still holds for flat ones?
- **Today:** The prefix placement applies to every document: in a flat document with A-01 and B-01, adding A-02 lands after A-01. APP-02's sentence no longer describes that.
- **Rules:** keeper.apply#APP-02, keeper.format#DOC-15

### Sub-sections when the audit combines documents

- **Question:** When the audit merges one document into another, should the absorbed document's sub-section headings and descriptions be carried over?
- **Today:** They go with the deleted file; its rules land in the target after the last rule with their prefix, or at the end. The audit is told that sub-sections exist but is not shown which one a rule stands in.
- **Rules:** keeper.document#NEW-27, keeper.format#DOC-15

### Wording of the sync rule for the domain model

- **Question:** keeper.git#ONT-01 says sync follows concepts or actors that changed files or candidate rules touch. Should it be reworded to what the code now does: only concepts and transitions whose own cited code changed?
- **Today:** Sync counts a concept or transition as touched only when a changed hunk reaches code the model cites for it. A rule that merely names a concept, and an actor (which cites no code), trigger nothing. The rule's example still holds.
- **Rules:** keeper.git#ONT-01

### Audit undo and the domain model

- **Question:** Should an audit's changes to the domain model and its rewording to canonical names be planned with its other corrections, so they are in the undo copy before they are written?
- **Today:** They are added to the undo copy after they are written; if the process is killed in between, audit --undo refuses those files as changed.
- **Rules:** keeper.audit#AUDIT-10, keeper.audit#ONT-01
