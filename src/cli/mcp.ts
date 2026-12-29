import { statSync } from "node:fs";
import { resolve } from "node:path";
import { serveMcp } from "../mcp/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { parseFlags } from "./write.ts";

/**
 * `speckeeper mcp`: speaks the Model Context Protocol on stdin and stdout
 * until stdin closes. The default project is the one of `--project`, or of the
 * working directory; a call can name any other tracked project. stdout carries protocol messages and nothing else, so
 * this command prints no summary and takes no `--json`.
 */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({ args: [...args], options: { project: { type: "string" }, only: { type: "boolean", default: false } }, allowPositionals: false, strict: true });
  const projectDir = values.project === undefined ? undefined : resolve(io.cwd, values.project);
  if (projectDir !== undefined && !statSync(projectDir, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`${projectDir} is not a folder`);
  // Set by `speckeeper describe` for the server it starts: its writes then go on under the lock that run holds.
  const parentLock = process.env["SPECKEEPER_PARENT_LOCK"] || undefined;
  await serveMcp({ projectDir, cwd: io.cwd, log: io.stderr, parentLock, only: values.only }, { input: process.stdin, write: io.stdout });
  return EXIT_OK;
}

export const mcpCommand: Command = {
  name: "mcp",
  usage: "speckeeper mcp [--project <dir>] [--only]",
  summary: "serve the requirements of this and your other tracked projects to a coding agent over the Model Context Protocol (stdio); --only serves this project alone",
  run,
};
