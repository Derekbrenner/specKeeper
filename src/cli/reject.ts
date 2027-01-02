import { parseRuleReference } from "../documents/index.ts";
import { rejectRule } from "../review/index.ts";
import type { RejectReport } from "../review/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatRejectReport(report: RejectReport): string {
  const lines: string[] = [];
  if (report.message !== null) lines.push(`Not rejected: ${report.address}: ${report.message}`);
  if (report.removed) {
    lines.push(report.write.outcome === "dry-run" ? "Would remove:" : "Removed:", `  ${report.removed.text}`, ...report.removed.examples.map((e) => `  ${e}`));
  }
  if (report.unreadSources.length > 0) {
    lines.push(`Cited lines that could not be read, so changes to them will not bring the rule back: ${report.unreadSources.join(", ")}`);
  }
  if (report.taken !== null) lines.push(`Note: ${report.taken}.`);
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, reason: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const [address, ...rest] = positionals;
  if (address === undefined || rest.length > 0) throw new UsageError("name one rule to reject, such as combat.weapons#LASER-01");
  if (!parseRuleReference(address)) throw new UsageError(`"${address}" is not a rule's address; write it as combat.weapons#LASER-01, or LASER-01 alone when one rule in force has that ID`);
  const reason = values.reason?.trim();
  if (reason !== undefined && (reason === "" || /[\r\n]/.test(reason))) throw new UsageError("--reason must be one line of text");
  const { allowDirty: _, ...options } = writeOptions(io, values);
  const report = await rejectRule(await resolveProject(io.cwd), { address, reason }, options);
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatRejectReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const rejectCommand: Command = {
  name: "reject",
  usage: "speckeeper reject <address> [--reason <text>] [--dry-run] [--yes] [--json]",
  summary: "remove an observed rule for good",
  run,
};
