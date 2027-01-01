import { formatPreview } from "../model/index.ts";
import { describeDomain } from "../pipeline/index.ts";
import type { DomainReport } from "../pipeline/index.ts";
import type { DomainRecord } from "../runs/index.ts";
import { EXIT_FAILED, EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

/** The entries a run wrote and dropped (ONT-05), as the command line and the run's page say them. */
export function formatDomain(domain: DomainRecord): string[] {
  const lines: string[] = [];
  const changed = domain.entries.filter((e) => e.outcome !== "unchanged");
  const same = domain.entries.length - changed.length;
  if (domain.document !== null) lines.push(`Domain model: ${domain.document}${domain.path === null ? "" : ` (${domain.path})`}${domain.created ? (domain.dryRun ? ", which would be created" : ", created") : ""}`);
  if (domain.parts > 1) lines.push(`The specification was too large for one request and was read in ${domain.parts} parts, so a concept two parts describe can have been proposed twice.`);
  lines.push(`${domain.dryRun ? "Entries that would be written" : "Entries written"} (${changed.length}):`, ...changed.map((e) => `  ${e.type} ${e.slug}: ${e.outcome}`));
  if (same > 0) lines.push(`${plural(same, "entry", "entries")} proposed as ${same === 1 ? "it is" : "they are"} already.`);
  lines.push(`Dropped (${domain.dropped.length}):`, ...domain.dropped.map((d) => `  ${d.what}: ${d.reason}`));
  if (domain.notes.length > 0) lines.push("Notes:", ...domain.notes.map((n) => `  ${n}`));
  return lines;
}

export function formatDomainReport(report: DomainReport): string {
  if (report.outcome === "empty") return "The specification has no rules to make a domain model from. Nothing was sent to a model.\n";
  const lines: string[] = [];
  if (report.outcome === "offline" || (report.outcome === "declined" && report.domain === null)) lines.push(`Nothing was sent to a model: ${report.reason}.`);
  else if (report.outcome === "dry-run") lines.push("Dry run: nothing was written.");
  else if (report.outcome === "cancelled") lines.push("Stopped on request. What was written before stays.");
  else if (report.outcome !== "written") lines.push(`The domain model was not changed${report.reason === null ? "" : `: ${report.reason}`}.`);
  if (report.domain !== null) lines.push(...formatDomain(report.domain));
  for (const e of report.errors) lines.push(`Error: ${e.subject === null ? "" : `${e.subject}: `}${e.message}`);
  for (const file of report.filesWritten) lines.push(`Wrote: ${file}`);
  if (report.outcome === "dry-run") lines.push(...(report.yaml === null ? ["No entry would be written, so there is no model to show."] : ["The Model that would be written:", "", "```yaml", report.yaml.trimEnd(), "```", ""]));
  const { usage } = report;
  const cost = usage === null ? "nothing was sent" : `${plural(usage.requests, "request")}, cost ${usage.costUsd === null ? "unknown" : `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}`}`;
  lines.push(`Model: ${report.model} (${report.provider}), ${cost}`, `Run: ${report.runId}`);
  return printable(lines.join("\n") + "\n");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { "allow-dirty": _, ...flags } = WRITE_FLAGS;
  const { values } = parseFlags({
    args: [...args],
    options: { ...flags, offline: { type: "boolean", default: false }, model: { type: "string" } },
    allowPositionals: false,
    strict: true,
  });
  const { json } = values;
  const project = await resolveProject(io.cwd);
  const confirmWrite = writeOptions(io, { ...values, "allow-dirty": false }).confirm!;

  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  let report: DomainReport;
  try {
    report = await describeDomain(
      project,
      { yes: values.yes, dryRun: values["dry-run"], offline: values.offline, model: values.model, args: [...args], signal: stop.signal },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          // Before anything is sent: the documents, the cited lines and the estimate (ONT-04).
          if (event.type === "plan" && !(json && values.yes)) {
            io.stderr(`Plan: send the rules of ${plural(event.plan.documents.length, "document")} (${plural(event.plan.rules, "rule")}, ${event.plan.cited} with the lines of code ${event.plan.cited === 1 ? "it cites" : "they cite"}) in ${plural(event.plan.requests, "request")}${event.plan.refresh ? ", with the domain model there is" : ""}\n${formatPreview(event.preview)}`);
          }
        },
        approve: async () => {
          if (io.ask) return io.ask("Send this to the model?");
          io.stderr("Nothing was sent. Pass --yes to send it.\n");
          return false;
        },
        confirmWrite,
      },
    );
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
  io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatDomainReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const domainCommand: Command = {
  name: "domain",
  usage: "speckeeper domain [--yes] [--dry-run] [--offline] [--model <name>] [--json]",
  summary: "write or refresh the domain model of a project that has a specification, from its rules and the code lines they cite; no code is surveyed and no rule changes",
  run,
};
