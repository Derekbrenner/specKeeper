/**
 * The playbook: how to document a project with SpecKeeper so that the result
 * could be used to rebuild it. Written once, in `playbook.md` beside this
 * file, and served word for word everywhere an agent or a person may look:
 *
 * - the MCP tool `document_project` and the MCP prompt of the same name,
 * - `speckeeper guide` on the command line,
 * - the prompt of the headless job, `speckeeper describe`.
 *
 * The MCP `instructions` are the short form: they say when to fetch it.
 *
 * The planning and building skills are served the same way (SKILL-02), by the
 * tool `get_workflow` and `speckeeper guide plan` or `build`. Their one source
 * is `.claude/skills/`, where Claude Code finds them in this repository and
 * where `src/connect` links to.
 */
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n").replace(/\s*$/, "\n");

/** The whole playbook, as Markdown, ending in one newline. */
export const PLAYBOOK: string = read("./playbook.md");

export const WORKFLOWS = ["plan", "build", "read"] as const;
export type Workflow = (typeof WORKFLOWS)[number];
/** The tool that returns a skill. */
export const WORKFLOW_TOOL = "get_workflow";

/** The skill for planning, building or reading, front matter included, so that saved as SKILL.md it is that skill. Read when asked for: most sessions need neither. */
export const workflowText = (workflow: Workflow): string => read(`../../.claude/skills/spec-${workflow}/SKILL.md`);

/** The tool and the prompt that return the playbook. One name, so that either leads to the other. */
export const PLAYBOOK_TOOL = "document_project";

/** What an agent is told before it has seen any tool: when the playbook applies and how to get it. */
export const PLAYBOOK_POINTER =
  `When asked to document, describe or specify a project or application with SpecKeeper, or to restructure its specification, call ${PLAYBOOK_TOOL} first and follow the playbook it returns: ` +
  "which documents to write (product, the domain model, one per feature area, architecture, implementation, decisions), at what level, and with which tools. " +
  "Record the domain model first, with record_domain, right after reading the code: the concepts with their stored and derived state, the actors and the transitions. Write every rule in its names, keep each rule in the feature document that owns it and point to it by address from invariants and transitions, and keep the model current whenever a change touches it. " +
  "Spec documents are Markdown: write prose and reword rules with your ordinary file edits if you like, use these tools for rules with citations, moves, decisions, queries and checks, and call adopt_edits after editing files. Never edit .speckeeper/ yourself.";

/** The same for planning and building. */
export const WORKFLOW_POINTER =
  `When asked to plan a change to such a project, or to build a plan from plans/, use the skill spec-plan or spec-build; when your session does not have it, call ${WORKFLOW_TOOL} and follow the text it returns. To read such a specification for a task, use the skill spec-read, or ${WORKFLOW_TOOL} with read: start at the domain model and open rules only as the task needs them.`;

/** What the user's turn says when the playbook is the whole task: the MCP prompt and the headless job. */
export function playbookTask(more = ""): string {
  return `${PLAYBOOK}\n---\n\nDocument this project now, following the playbook above from step 1.${more === "" ? "" : ` ${more}`}\n`;
}
