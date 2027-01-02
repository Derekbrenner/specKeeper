import { parseRuleReference } from "../documents/index.ts";
import { dismissRemoval, removeRequirement } from "../requirements/index.ts";
import type { RemoveReport } from "../requirements/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatRemoveReport(report: RemoveReport): string {
  const lines: string[] = [];
  const would = report.write.outcome === "dry-run";
  if (report.outcome === "refused") lines.push(`Not ${report.message?.includes("code to remove") ? "dismissed" : "removed"}: ${report.address}: ${report.message}`);
  else if (report.outcome === "dismissed") lines.push(`${would ? "Would dismiss" : "Dismissed"} ${report.address}: it is no longer listed as code to remove.`);
  else {
    lines.push(`${would ? "Would remove" : "Removed"} ${report.address}: it is in History as retired.`);
    if (report.codeToRemove.length > 0) {
      lines.push("  The code it cited is still there, so it is listed as code to remove:");
      for (const c of report.codeToRemove) lines.push(`    ${c.path}:${c.lines[0]}-${c.lines[1]}`);
      lines.push(`  If the code stays: speckeeper remove ${report.address} --dismiss`);
    }
  }
  if (report.taken !== null) lines.push(`Note: ${report.taken}.`);
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

/** `speckeeper remove`: a person drops a rule in force, or dismisses the code-to-remove item it left (PLAN-03). */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, dismiss: { type: "boolean", default: false }, note: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const [address, ...rest] = positionals;
  if (address === undefined || rest.length > 0 || !parseRuleReference(address)) throw new UsageError("name one rule, such as combat.weapons#SHIELD-02, or SHIELD-02 alone when one rule in force has that ID");
  const { allowDirty: _, ...options } = writeOptions(io, values);
  const input = { address, ...(values.note === undefined ? {} : { note: values.note }) };
  const project = await resolveProject(io.cwd);
  const report = values.dismiss ? await dismissRemoval(project, input, options) : await removeRequirement(project, input, options);
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatRemoveReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const removeCommand: Command = {
  name: "remove",
  usage: "speckeeper remove <address> [--note <why>] [--dismiss] [--dry-run] [--yes] [--json]",
  summary: "drop a rule in force: it goes to History, and while the code it cited is still there it is listed as code to remove; --dismiss takes it off that list",
  run,
};
