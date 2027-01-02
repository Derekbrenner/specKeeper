import { parseRuleReference } from "../documents/index.ts";
import { resolveDispute } from "../review/index.ts";
import type { Resolution, ResolveReport } from "../review/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatResolveReport(report: ResolveReport): string {
  const lines: string[] = [];
  const would = report.write.outcome === "dry-run";
  if (report.message !== null) lines.push(`Not resolved: ${report.address}: ${report.message}`);
  else if (report.resolution === "regression") lines.push(`${would ? "Would list" : "Listed"} ${report.address} as a known regression. The rule and its text stay; a later sync clears it when the behavior is back.`);
  else if (report.resolution === "dismiss") lines.push(`${would ? "Would dismiss" : "Dismissed"} the dispute on ${report.address}. The rule stays as it is, and the same change will not raise it again.`);
  else if (report.retired) lines.push(`${would ? "Would retire" : "Retired"} ${report.address} to History: the behavior was removed on purpose.`);
  else if (report.replacement) {
    lines.push(`${would ? "Would supersede" : "Superseded"} ${report.address} with ${report.replacement.address}:`, `  ${report.replacement.text}`);
    if (report.replacement.example !== null) lines.push(`  Example: ${report.replacement.example}`);
  }
  if (report.taken !== null) lines.push(`Note: ${report.taken}.`);
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { "allow-dirty": _flag, ...flags } = WRITE_FLAGS;
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...flags, regression: { type: "boolean", default: false }, intended: { type: "boolean", default: false }, dismiss: { type: "string" }, text: { type: "string" }, example: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const [address, ...rest] = positionals;
  if (address === undefined || rest.length > 0) throw new UsageError("name one disputed rule, such as combat.weapons#LASER-01");
  if (!parseRuleReference(address)) throw new UsageError(`"${address}" is not a rule's address; write it as combat.weapons#LASER-01, or LASER-01 alone when one rule in force has that ID`);
  const ways = [values.regression, values.intended, values.dismiss !== undefined].filter(Boolean).length;
  if (ways !== 1) throw new UsageError("say how to resolve it: exactly one of --regression, --intended and --dismiss <reason>");
  if ((values.text !== undefined || values.example !== undefined) && !values.intended) throw new UsageError("--text and --example go with --intended");
  if (values.dismiss !== undefined && (values.dismiss.trim() === "" || /[\r\n]/.test(values.dismiss))) throw new UsageError("--dismiss takes the reason, as one line of text");
  const resolution: Resolution = values.regression ? { kind: "regression" } : values.dismiss !== undefined ? { kind: "dismiss", reason: values.dismiss } : { kind: "intended", text: values.text, example: values.example };
  const { allowDirty: _, ...options } = writeOptions(io, { ...values, "allow-dirty": false });
  const report = await resolveDispute(await resolveProject(io.cwd), { address, resolution }, options);
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatResolveReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const resolveCommand: Command = {
  name: "resolve",
  usage: "speckeeper resolve <address> --regression | --intended [--text <new wording>] [--example <text>] | --dismiss <reason> [--dry-run] [--yes] [--json]",
  summary: "settle a dispute: the code is wrong, the change is intended, or the finding does not apply",
  run,
};
