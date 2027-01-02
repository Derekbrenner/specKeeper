import { parseAddress, parseRuleReference } from "../documents/index.ts";
import { confirmRules, editAndConfirmRule } from "../review/index.ts";
import type { ConfirmReport, EditConfirmReport } from "../review/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatConfirmReport(report: ConfirmReport): string {
  const notes = report.results.flatMap((r) => (r.message === null ? [] : [`${r.outcome === "refused" ? "Not confirmed" : "Unchanged"}: ${r.address}: ${r.message}\n`]));
  if (report.results.length === 0) notes.push("No observed rules to confirm.\n");
  notes.push(...report.taken.map((t) => `Note: ${t}.\n`));
  return printable(notes.join("") + formatWriteSummary(report.write));
}

export function formatEditReport(report: EditConfirmReport): string {
  const lines: string[] = [];
  if (report.message !== null) lines.push(`Not confirmed: ${report.address}: ${report.message}`);
  if (report.reworded) lines.push(report.write.outcome === "dry-run" ? "Would reword:" : "Reworded:", `  from: ${report.reworded.before}`, `  to:   ${report.reworded.after}`);
  if (report.taken !== null) lines.push(`Note: ${report.taken}.`);
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({ args: [...args], options: { ...WRITE_FLAGS, text: { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length === 0) throw new UsageError("name the rules to confirm, such as combat.weapons#LASER-01, or a whole document");
  const bad = positionals.find((p) => parseAddress(p) === null && parseRuleReference(p) === null);
  if (bad !== undefined) throw new UsageError(`"${bad}" is not an address; write it as combat.weapons#LASER-01, or LASER-01 alone when one rule in force has that ID`);
  const { allowDirty: _, ...options } = writeOptions(io, values);
  if (values.text !== undefined) {
    // Edit then confirm: the rule gets this wording and becomes a decision, in one write.
    const [address, ...rest] = positionals;
    if (rest.length > 0 || !parseRuleReference(address!)) throw new UsageError("--text rewords one rule; name exactly one, such as combat.weapons#LASER-01");
    const report = await editAndConfirmRule(await resolveProject(io.cwd), { address: address!, text: values.text }, options);
    io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatEditReport(report));
    return report.ok ? EXIT_OK : EXIT_FAILED;
  }
  const report = await confirmRules(await resolveProject(io.cwd), positionals.map((address) => ({ address })), options);
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatConfirmReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const confirmCommand: Command = {
  name: "confirm",
  usage: "speckeeper confirm <address>... [--text <new wording>] [--dry-run] [--yes] [--json]",
  summary: "turn observed rules, or all of a document's, into decisions; --text rewords one rule first",
  run,
};
