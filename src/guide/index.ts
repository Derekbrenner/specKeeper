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
 */
import { readFileSync } from "node:fs";

/** The whole playbook, as Markdown, ending in one newline. */
export const PLAYBOOK: string = readFileSync(new URL("./playbook.md", import.meta.url), "utf8").replace(/\r\n?/g, "\n").replace(/\s*$/, "\n");

/** The tool and the prompt that return the playbook. One name, so that either leads to the other. */
export const PLAYBOOK_TOOL = "document_project";

/** What an agent is told before it has seen any tool: when the playbook applies and how to get it. */
export const PLAYBOOK_POINTER =
  `When asked to document, describe or specify a project or application with SpecKeeper, or to restructure its specification, call ${PLAYBOOK_TOOL} first and follow the playbook it returns: ` +
  "which documents to write (product, one per feature area, architecture, implementation, decisions), at what level, and with which tools. " +
  "Spec documents are Markdown: write prose and reword rules with your ordinary file edits if you like, use these tools for rules with citations, moves, decisions, queries and checks, and call adopt_edits after editing files. Never edit .speckeeper/ yourself.";

/** What the user's turn says when the playbook is the whole task: the MCP prompt and the headless job. */
export function playbookTask(more = ""): string {
  return `${PLAYBOOK}\n---\n\nDocument this project now, following the playbook above from step 1.${more === "" ? "" : ` ${more}`}\n`;
}
