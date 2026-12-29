import { initProject } from "../project/init.ts";
import { EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { WRITE_FLAGS, parseFlags } from "./write.ts";

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, id: { type: "string" }, "spec-root": { type: "string" } },
    allowPositionals: false,
    strict: true,
  });
  const dryRun = values["dry-run"];
  const result = await initProject(io.cwd, { id: values.id, specRoot: values["spec-root"], dryRun });
  if (values.json) {
    io.stdout(JSON.stringify({ command: "init", ok: true, dryRun, ...result }, null, 2) + "\n");
    return EXIT_OK;
  }
  for (const warning of result.warnings) io.stderr(`speckeeper: ${warning}\n`);
  if (dryRun) io.stdout(result.diff);
  const lines = [
    result.created
      ? `${dryRun ? "Would set up" : "Set up"} project ${result.id} in ${result.projectRoot}, specs under ${result.specRoot}/.`
      : `Project ${result.id} is already set up in ${result.projectRoot}.`,
  ];
  if (result.filesWritten.length > 0) lines.push(dryRun ? "Files that would be written:" : "Files written:", ...result.filesWritten.map((f) => `  ${f}`));
  io.stdout(lines.join("\n") + "\n");
  return EXIT_OK;
}

export const initCommand: Command = {
  name: "init",
  usage: "speckeeper init [--id <id>] [--spec-root <dir>] [--dry-run] [--json]",
  summary: "create .speckeeper/project.toml",
  run,
};
