---
name: spec-read
description: Read a SpecKeeper specification for a task without loading all of it. Start at the domain model, follow it to the rules that govern what the task touches, and open documents last. Use before answering what a project should do, before changing its code, and at the start of planning or building.
---

# Reading a specification with SpecKeeper

Start at the world and end at the rule. Go only as deep as the task needs: a specification read whole fills your context with rules the task never touches.

SpecKeeper's MCP tools are named `mcp__speckeeper__<tool>`. If they are deferred, load the ones you need in one ToolSearch call. When working on a project other than the session's folder, pass `project` in every call.

## 1. The world

Call `load_world` with no argument. It returns an outline of the domain model: the concepts the specification is written in, their states, the actors, the transitions between states, and the addresses of the rules that always hold for each. It is short; read all of it.

If the project has no domain model, `load_world` says so. Then call `list_documents` for the shape of the specification and go on at step 2 with `get_context`. Tell the user that `speckeeper domain` builds the model from the rules there are.

## 2. The part the task touches

Name what the task is about in the model's own words, then load that part:

| You know | Call | You get |
|---|---|---|
| The concepts or actors | `load_world` with `focus` and `depth: 1` | Those entries in full, with the text of their invariants and transitions, and their neighbours in outline |
| The files you will change | `get_context` with `paths` | The concepts those files touch, lean, with the addresses of the rules that always hold for them, and the rules of the documents that cover the files; `detail: ["rules"]` adds the text of the rules pointed to |
| Only a word from the request | `get_context` with `query`, or `list_requirements` with `query` and status `["any"]` | The rules that use the word |

Raise `depth` to 2 only when a neighbour turns out to matter. Pass `limit` when your context is tight.

Before you change code, call `check_impact` with the concepts you will touch: it lists the invariants at risk, the transitions with their cited lines, open disputes and work not yet built.

## 3. The rule

For a rule you will rely on, change or cite, call `get_requirement`: its examples, the code and tests it cites, and whether the quotes still hold. Call `inspect_concept` when you need every rule that mentions one entry.

Open a whole document with `get_document` only for its prose (intent, boundaries, decisions) or when the task is about that document itself.

## What the answers mean

- **confirmed** is intent: the code must do it. **observed** is what the code did when it was read, and nobody decided it: never treat it as intent. **disputed** is intent the code contradicts today.
- **unimplemented** cites no code. **implemented** cites code whose quotes still hold. **verified** adds that a named test exists, never that it passes. **stale** means a cited quote is gone.
- An **invariant** holds across features. Check the invariants of every concept you touch first, also when the files you edit belong to another document.
- A transition marked disputed has a rule the code contradicts: find out which is right before building on it.

## Do not

- Read the spec files top to bottom, or call `list_domain`, `list_requirements` or `get_document` for everything "to be safe".
- Answer from the outline alone when the question turns on a rule's exact wording or example: open the rule.
- Edit anything under `.speckeeper/`.

## When the model does not have the word

A task may use a name no concept has. Search the rules for it. If the rules use it for something the model already names, add it as an alias with `record_domain`; if it is a concept the model lacks, add the concept and point it at the rules that govern it. The model is yours to keep current, and it waits for nobody's approval.

## Say what you read

When you answer or plan from the specification, name the rules by address, and say which part of the world you loaded and what you left unread.
