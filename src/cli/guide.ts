import { PLAYBOOK } from "../guide/index.ts";
import { EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { parseFlags } from "./write.ts";

/**
 * `speckeeper guide`: prints the playbook for documenting a project, the same
 * text the MCP tool `document_project` returns and `speckeeper describe`
 * gives its agent. For pasting into an agent that has no MCP, and for reading.
 */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({ args: [...args], options: { json: { type: "boolean", default: false } }, allowPositionals: false, strict: true });
  io.stdout(values.json ? JSON.stringify({ command: "guide", ok: true, playbook: PLAYBOOK }, null, 2) + "\n" : PLAYBOOK);
  return EXIT_OK;
}

export const guideCommand: Command = {
  name: "guide",
  usage: "speckeeper guide [--json]",
  summary: "print the playbook an agent follows to document a project: which documents, at what level, with which tools",
  run,
};
