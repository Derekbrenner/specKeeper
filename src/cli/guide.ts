import { PLAYBOOK, WORKFLOWS, workflowText } from "../guide/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { parseFlags } from "./write.ts";

/**
 * `speckeeper guide`: prints the playbook for documenting a project, the same
 * text the MCP tool `document_project` returns and `speckeeper describe`
 * gives its agent. For pasting into an agent that has no MCP, and for reading.
 * `speckeeper guide plan`, `build` and `read` print the three skills, as the MCP tool
 * `get_workflow` returns them (SKILL-02, SKILL-03).
 */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({ args: [...args], options: { json: { type: "boolean", default: false } }, allowPositionals: true, strict: true });
  if (positionals.length > 0) {
    const workflow = WORKFLOWS.find((w) => w === positionals[0]);
    if (workflow === undefined || positionals.length > 1) throw new UsageError(`name one of ${WORKFLOWS.join(", ")}, or nothing for the playbook`);
    const text = workflowText(workflow);
    io.stdout(values.json ? JSON.stringify({ command: "guide", ok: true, workflow, text }, null, 2) + "\n" : text);
    return EXIT_OK;
  }
  io.stdout(values.json ? JSON.stringify({ command: "guide", ok: true, playbook: PLAYBOOK }, null, 2) + "\n" : PLAYBOOK);
  return EXIT_OK;
}

export const guideCommand: Command = {
  name: "guide",
  usage: "speckeeper guide [plan | build | read] [--json]",
  summary: "print the playbook an agent follows to document a project, or the skill for planning or building a change or for reading a specification",
  run,
};
