import { parseRuleReference } from "../documents/index.ts";
import { rewordRequirement } from "../requirements/index.ts";
import type { RewordReport } from "../requirements/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatRewordReport(report: RewordReport): string {
  const lines: string[] = [];
  const would = report.write.outcome === "dry-run";
  if (report.message !== null) lines.push(`Not reworded: ${report.address}: ${report.message}`);
  else {
    lines.push(`${would ? "Would reword" : "Reworded"} ${report.address}${report.replacement ? ` as ${report.replacement.address}` : ""}: confirmed, not implemented.`);
    if (report.replacement) lines.push(`  ${report.replacement.text}`);
    if (report.replaced) {
      lines.push(`  Was: ${report.replaced.text}`);
      for (const c of report.replaced.code) lines.push(`  Implemented today, for the wording before: ${c.path}:${c.lines[0]}-${c.lines[1]}`);
      if (report.replaced.code.length === 0) lines.push("  The wording before cited no code.");
    }
  }
  if (report.taken !== null) lines.push(`Note: ${report.taken}.`);
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

/** `speckeeper reword`: a person changes what a rule in force asks for (PLAN-01). */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, text: { type: "string" }, example: { type: "string", multiple: true, default: [] as string[] }, note: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const [address, ...rest] = positionals;
  if (address === undefined || rest.length > 0 || !parseRuleReference(address)) throw new UsageError("name one rule, such as combat.weapons#LASER-01, or LASER-01 alone when one rule in force has that ID");
  if (values.text === undefined) throw new UsageError("give the new wording with --text");
  const { allowDirty: _, ...options } = writeOptions(io, values);
  const report = await rewordRequirement(
    await resolveProject(io.cwd),
    { address, text: values.text, ...(values.example.length > 0 ? { examples: values.example } : {}), ...(values.note === undefined ? {} : { note: values.note }) },
    options,
  );
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatRewordReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const rewordCommand: Command = {
  name: "reword",
  usage: "speckeeper reword <address> --text <new wording> [--example <text>]... [--note <why>] [--dry-run] [--yes] [--json]",
  summary: "change what a rule in force asks for: the new wording is confirmed and not implemented, and keeps the wording before and the code it cited",
  run,
};
