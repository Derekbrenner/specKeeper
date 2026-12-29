import { moveRequirements } from "../authoring/index.ts";
import type { MoveRequirementsReport } from "../authoring/index.ts";
import { isDocumentId } from "../documents/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatMoveReport(report: MoveRequirementsReport, dryRun: boolean): string {
  const lines: string[] = [];
  if (report.message !== null) lines.push(`${report.ok ? "Note" : "Not moved"}: ${report.message}`);
  if (report.moved.length > 0) lines.push(dryRun ? "Would move:" : "Moved:", ...report.moved.map((m) => `  ${m.from} -> ${m.to}`));
  if (report.notes.length > 0) lines.push("To correct by hand:", ...report.notes.map((n) => `  ${n}`));
  return printable((report.ok ? formatWriteSummary(report.write) : "") + lines.join("\n") + "\n");
}

/**
 * `speckeeper move`: rules to another document, with their text, label,
 * examples, tags and evidence. What the MCP tool `move_requirements` does.
 */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({ args: [...args], options: { ...WRITE_FLAGS, to: { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length === 0) throw new UsageError("name the rules to move, such as combat.weapons#LASER-01");
  if (values.to === undefined) throw new UsageError("name the document they go to with --to");
  if (!isDocumentId(values.to)) throw new UsageError(`"${values.to}" is not a document ID`);
  // A person's own rearrangement goes into files with uncommitted changes too, as `add` does.
  const { allowDirty: _, ...options } = writeOptions(io, values);
  const report = await moveRequirements(await resolveProject(io.cwd), { addresses: positionals, to: values.to }, options);
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatMoveReport(report, values["dry-run"]));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const moveCommand: Command = {
  name: "move",
  usage: "speckeeper move <address>... --to <document> [--dry-run] [--yes] [--json]",
  summary: "move rules to another document with their examples, tags and evidence; their addresses change and the run records both",
  run,
};
