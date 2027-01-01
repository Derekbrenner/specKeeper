import type { Connection } from "../connect/index.ts";
import { initProject } from "../project/init.ts";
import { EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { track, trackedLine } from "./project.ts";
import { WRITE_FLAGS, parseFlags } from "./write.ts";

/** What was, or would be, done to Claude Code, as lines for the person. */
function connectionLines(connection: Connection, dryRun: boolean): string[] {
  if (!connection.found) return ["Claude Code was not found, so it was not connected. Once it is installed, run init again."];
  const changed = connection.parts.filter((p) => p.state === (dryRun ? "missing" : "added"));
  if (changed.length > 0) {
    return [
      dryRun ? "Would connect Claude Code, for this user and every project:" : "Connected Claude Code, for this user and every project:",
      ...changed.map((p) => `  ${p.kind === "server" ? "MCP server" : "skill"} ${p.name}, in ${p.where}`),
      ...(dryRun ? [] : ["Sessions that are open already see it once they are restarted."]),
    ];
  }
  return connection.parts.every((p) => p.state === "connected") ? ["Claude Code is connected."] : [];
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, id: { type: "string" }, "spec-root": { type: "string" }, "no-connect": { type: "boolean", default: false } },
    allowPositionals: false,
    strict: true,
  });
  const dryRun = values["dry-run"];
  const result = await initProject(io.cwd, { id: values.id, specRoot: values["spec-root"], dryRun });
  // After the project: a folder that cannot be set up changes nothing for the user either.
  const connector = values["no-connect"] ? undefined : io.claudeCode;
  const claudeCode = connector === undefined ? null : dryRun ? connector.inspect(result.projectRoot) : await connector.connect(result.projectRoot);
  const tracked = dryRun ? null : track(io, result.projectRoot);
  if (values.json) {
    io.stdout(JSON.stringify({ command: "init", ok: true, dryRun, ...result, tracked: tracked === null ? null : { id: tracked.entry.id, name: tracked.entry.name, added: tracked.added }, claudeCode }, null, 2) + "\n");
    return EXIT_OK;
  }
  for (const warning of result.warnings) io.stderr(`speckeeper: ${warning}\n`);
  for (const part of claudeCode?.parts ?? []) {
    if (part.state === "blocked") io.stderr(`speckeeper: ${part.kind === "server" ? "MCP server" : "skill"} ${part.name} is not connected: ${part.detail}\n`);
  }
  if (dryRun) io.stdout(result.diff);
  const lines = [
    result.created
      ? `${dryRun ? "Would set up" : "Set up"} project ${result.id} in ${result.projectRoot}, specs under ${result.specRoot}/.`
      : `Project ${result.id} is already set up in ${result.projectRoot}.`,
  ];
  if (result.filesWritten.length > 0) lines.push(dryRun ? "Files that would be written:" : "Files written:", ...result.filesWritten.map((f) => `  ${f}`));
  const listed = trackedLine(tracked);
  if (listed !== null) lines.push(listed);
  if (claudeCode !== null) lines.push(...connectionLines(claudeCode, dryRun));
  io.stdout(lines.join("\n") + "\n");
  return EXIT_OK;
}

export const initCommand: Command = {
  name: "init",
  usage: "speckeeper init [--id <id>] [--spec-root <dir>] [--no-connect] [--dry-run] [--json]",
  summary: "set up this folder as a project, add it to the workspace's projects and connect Claude Code to SpecKeeper",
  run,
};
