import { formatPreview } from "../model/index.ts";
import { RENEW_MODEL, renewCitations } from "../pipeline/renew.ts";
import type { RenewReport, RenewResultKind } from "../pipeline/renew.ts";
import { formatRepairs } from "../requirements/index.ts";
import { EXIT_FAILED, EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

const TITLES: readonly (readonly [RenewResultKind, string])[] = [
  ["renewed", "Renewed"],
  ["no-longer", "Still stale, the code no longer does what the rule says"],
  ["cannot-tell", "Still stale, the model could not tell"],
  ["rejected", "Still stale, the answer did not hold up"],
  ["not-looked-at", "Still stale, not looked at"],
];

export function formatRenewReport(report: RenewReport, dryRun = false): string {
  // First, because the repair comes first: what it found is not asked about (CITE-03).
  const lines: string[] = formatRepairs(report, dryRun);
  if (report.outcome === "nothing-stale") return printable([...lines, "No citation is stale. Nothing was sent to a model."].join("\n") + "\n");
  if (report.outcome === "offline" || report.outcome === "declined") lines.push(`Nothing was sent to a model: ${report.reason}.`, "Stale:", ...report.results.map((r) => `  ${r.address}`));
  else {
    if (report.outcome === "dry-run") lines.push("Dry run: nothing was written.");
    if (report.outcome === "cancelled") lines.push("Stopped on request. What was written before stays.");
    for (const [kind, title] of TITLES) {
      const items = report.results.filter((r) => r.result === kind);
      if (items.length === 0) continue;
      lines.push(`${report.outcome === "dry-run" && kind === "renewed" ? "Would be renewed" : title}:`);
      for (const r of items) lines.push(`  ${r.address}: ${r.reason}`, ...r.code.map((c) => `    ${c.path}:${c.lines[0]}-${c.lines[1]}`));
    }
  }
  for (const e of report.errors) lines.push(`Error: ${e.subject === null ? "" : `${e.subject}: `}${e.message}`);
  for (const file of report.filesWritten) lines.push(`Wrote: ${file}`);
  const { usage } = report;
  const cost = usage === null ? "nothing was sent" : `${plural(usage.requests, "request")}, cost ${usage.costUsd === null ? "unknown" : `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}`}`;
  lines.push(`Model: ${report.model} (${report.provider}), ${cost}`, `Run: ${report.runId}`);
  return printable(lines.join("\n") + "\n");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, offline: { type: "boolean", default: false }, model: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const project = await resolveProject(io.cwd);
  const { json } = values;
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  let report: RenewReport;
  try {
    report = await renewCitations(
      project,
      { rules: positionals, yes: values.yes, dryRun: values["dry-run"], offline: values.offline, model: values.model, args: [...args], signal: stop.signal },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          if (event.type === "plan" && !(json && values.yes)) io.stderr(printable(`Plan: ${plural(event.plan.rules.length, "stale rule")} in ${plural(event.plan.requests, "request")}\n${event.plan.rules.map((r) => `  ${r}\n`).join("")}`) + formatPreview(event.preview));
        },
        approve: async () => {
          if (io.ask) return io.ask("Send this to the model?");
          io.stderr("Nothing was sent. Pass --yes to send it.\n");
          return false;
        },
        confirmWrite: writeOptions(io, values).confirm!,
      },
    );
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
  io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatRenewReport(report, values["dry-run"]));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const renewCommand: Command = {
  name: "renew",
  usage: "speckeeper renew [<address>]... [--yes] [--dry-run] [--offline] [--model <name>] [--allow-dirty] [--json]",
  summary: `renew stale citations where the edited code still does what the rule says; asks ${RENEW_MODEL} unless --model names another`,
  run,
};
