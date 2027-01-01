# Documenting a project with SpecKeeper

The goal is a specification from which someone could rebuild this application with different technology, and a short record of the choices they would otherwise have to rediscover.

## Files and tools

Spec documents are Markdown files in the spec folder. Edit them with your file tools where that is natural, and use a tool for what a file edit cannot carry.

| Do this | With |
|---|---|
| Create a document | `write_document` |
| Write or change prose: Intent, your own sections, tables, a flow | a file edit, or `write_document` |
| Add rules read from the code | `add_requirements`: it checks and stores the citations |
| Reword a rule, reorder rules, move one to another document | a file edit, or `move_requirements` |
| Record the domain model | `record_domain` |
| Record decisions and open questions | `record_decisions` |
| See what exists, is unimplemented or still missing | `list_documents`, `get_document`, `list_domain`, `list_requirements`, `check_spec` |

After direct edits call `adopt_edits`, before you report and before any tool call that depends on them: it gives new rules their IDs, carries citations along and lists what it could not match. Cite a rule you typed yourself with `mark_implemented`.

Never edit anything under `.speckeeper/`: evidence written by hand is wrong or lost.

In a document, `## Requirements` holds one line per rule, `- [SPEED-01] {observed} One sentence.`, and `## Examples` one line per example with the same ID, `- [SPEED-01] A concrete case.`. Group rules that share context under a `###` heading in Requirements, with a sentence on what they share. A new rule may carry a bare tag, `[SPEED]`, in both places. Leave `## History` alone. Every other `##` section is yours.

## Steps

1. Call `document_project`. If it is not set up, call `add_project` or run `speckeeper init`.
2. Read the code before writing anything: entry points, what a user or caller touches, the README and the setup files. Note file and line for what you will cite.
3. Record the domain model with `record_domain`, as below.
4. Create each document with `write_document`: kind, title, the `paths` it covers, links and an Intent of two or three sentences. Write its prose sections in the same call or in the file.
5. Add its rules with `add_requirements`, basis `code`, up to about 15 per call, each with an example and the code that shows it.
6. Record decisions and open questions with `record_decisions`.
7. Call `adopt_edits` if you edited files, then `check_spec`, and fix what it reports. Repeat until it has no errors and no advice you can act on.
8. Tell the user what you wrote: the documents, how many rules, the decisions, and the open questions. Say that every rule is observed until they confirm it.

When documents exist already, extend and rearrange them. Do not start over, and do not reword or remove a confirmed rule.

## The documents

| Document | kind | What it holds |
|---|---|---|
| Product | `product` | What the application is for and for whom; the few things that must always be true, as rules; a Boundaries section for what it does not do; a section "How this specification is organized" with a table of the documents, the question each answers and whether a rebuild needs it; and when a rebuild counts as complete. |
| Domain | `domain` | See below. |
| One per feature area | `behavior` | What a user or caller can observe: inputs, results, defaults, limits they would notice, errors. When there is a screen, one of them says what the user sees and does: the layout and the main flow as prose sections, what must hold as rules. |
| Architecture | `architecture` | The parts and what each is responsible for and must not know about; the flow of one request; the information kept and how long it lives; the operations offered. Tables and a flow sketch in prose sections, the guarantees as rules. |
| Implementation | `implementation` | The values needed to run, configure or connect to today's version: ports, setting names, file locations. A rebuild may change them. None, no document. |
| Decisions | `decision` | Made by `record_decisions`. See below. |

Give the documents one namespace: `app.product`, `app.domain`, `app.search`, `app.architecture`, `app.implementation`.

How many documents: a feature area is a group of behavior a user would name, such as "search" or "export", not a folder. It takes in all its folders and tests. Split a document that covers two things a user names separately; fold one with next to nothing to say into its neighbor. A project of one or two source files needs product, one or two behavior documents, architecture and implementation; a single script needs product, one behavior document and implementation.

## The domain model

`app.domain` holds a `## Model` YAML block: the concepts the rules are about, each with its stored state apart from derived properties, the actors, and the transitions between states. Record it right after reading the code, then write every rule in its canonical names. Rules stay in the feature documents that own them: once they exist, point to them by address from a concept's `invariants` and a transition's `rules`, and never move a rule into `app.domain`. Update the model whenever a change touches it. `load_world` reads it.

## The level

Product, behavior and architecture must stay true if the application were rewritten in another language and framework. Ask of each rule: would this still hold after such a rewrite? If not, it belongs in the implementation document, or in none.

So in those three: no file, function, library or endpoint names and no exact values, unless a user depends on them. A range the user sees, the keys they press, markup they type and a file format they exchange are behavior. A port and a setting name are implementation.

When an implementation rule restates a general rule with today's exact values, pass `refines` with the general rule's address.

Each behavior has one owner: write it in the document of the feature it belongs to, and let others link to that document instead of repeating it. Two features that share a port or an allowed origin share one implementation rule.

Write product decisions: what the person who wanted the product would tell the builder unasked. Leave out design details the builder was free to settle (what a screen shows, looks, which key does what, how an automatic part works) and engineering decisions: timeouts, retries, tuning values, limits, input checks, error handling. One rule is one whole capability, in one short sentence.

Leave out code the project did not write, licenses, asset metadata and test fixtures, unless the user names them, and say in your report what you left out.

A rule is one sentence about one observable behavior, in the present tense. Its example has concrete values.

## Decisions

Record the few choices, usually 3 to 8, that shape the product and that a rebuilder would have to rediscover or would be wrong to change casually. One entry each, never a rule per detail:

- which engines, models or outside services, and why these;
- shipped content such as a prompt, a template or a cheat sheet: where it lives, and in `detail` the text itself when it is under about 20 lines, otherwise a list of everything it must contain;
- setup and run: what must be installed, how it is started, what is fetched on first use;
- platform assumptions: operating system, hardware, one user, local only;
- a storage or file format others rely on.

Each entry says the choice today, why, what depends on it and where to change it, a sentence or two each. Where to change it is the one place for file and function names. If the code and documentation do not say why, write "not recorded" instead of guessing. Link the rules it concerns with `rules`; do not repeat the decision as rules.

## Open questions

Some behavior looks accidental: an edge case handled oddly, a limit with no reason, two paths that disagree, a missing guard. Record what happens today as a rule in the implementation document, and record an open question that names that rule (`record_decisions`, `questions`). Do not present it as intended, and do not leave it out.

## Trust

- What you read in the code is basis `code`. It is recorded as observed, which means "the code did this", never "someone decided this". Only a person confirms a rule.
- Something the user asks for that is not built yet is basis `request`: confirmed and unimplemented.
- Every rule cites the code that shows it: path, lines, and a quote copied exactly from the file. Do not write a rule you cannot cite.
- A statement found only in a README is a claim, not behavior. Cite the code instead where there is any. If only the README says it, cite the README and say in your report that the rule rests on documentation.

## What a good result looks like

For a small reading-list application:

```text
app.product      [PRIVATE-01] {observed} Saved links stay on the user's own device and are not sent anywhere.
                 Example: A user with no account saves a link and finds it again after a restart.

app.tags         [TAG-01] {observed} A link can carry any number of tags, and choosing a tag lists only the links that carry it.
                 Example: With "rust" on two of five links, choosing "rust" lists those two.

app.implementation
                 [PORT-01] {observed} The server listens on port 8080 unless READING_PORT is set.
                 Example: With READING_PORT=9000 the list opens at http://localhost:9000.

Decision         Search engine
                 Choice today: the full-text index built into the embedded database.
                 Why: no second service to install; fast enough for one user's links.
                 Depends on it: search-as-you-type, ranking by recency.
                 Change it in: the storage module's search function and its schema file.

Open question    Duplicate links
                 Question: Should saving an address that is already saved be refused?
                 Today: a second entry is created.
                 Rules: app.implementation#SAVE-02
```

The first two rules would survive a rewrite; the third would not.
