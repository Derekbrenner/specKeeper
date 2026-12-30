import { formatPreview } from "../model/index.ts";
import { auditSpec, undoAudit } from "../pipeline/index.ts";
import type { AuditReport, UndoAuditReport } from "../pipeline/index.ts";
import type { AuditCorrectionRecord, AuditRecord } from "../runs/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

const KINDS: readonly (readonly [AuditCorrectionRecord["kind"], string])[] = [
  ["combine", "Documents combined"],
  ["merge", "Rules merged"],
  ["move", "Rules moved"],
  ["remove", "Rules removed"],
  ["correct", "Rules corrected"],
];

function formatCorrection(c: AuditCorrectionRecord): string[] {
  const [after] = c.after;
  const from = c.before.map((b) => b.address).join(", ");
  const lines = [`  ${from}${after && after.address !== from ? ` -> ${after.address}` : ""}${c.category === null ? "" : ` (${c.category})`}: ${c.reason}`];
  if (c.kind === "merge" || c.kind === "correct" || c.kind === "remove") lines.push(...c.before.map((b) => `    was ${b.address}: ${b.text}`));
  if (after && (c.kind === "merge" || c.kind === "correct")) lines.push(`    now: ${after.text}`);
  for (const l of c.lost) lines.push(`    No longer stated: ${l.value} (${l.rules.join(", ")})`);
  if (c.citationsLeftOut.length > 0) lines.push(`    Citations left out, because the rule is a person's: ${c.citationsLeftOut.join(", ")}`);
  if (c.kind === "combine") lines.push(...c.moved.map((m) => `    ${m.from} -> ${m.to}`));
  return [...lines, ...c.notes.map((n) => `    Note: ${n}`)];
}

export function formatAudit(audit: AuditRecord): string[] {
  const size = (s: AuditRecord["before"]): string => `${plural(s.documents, "document")} and ${plural(s.rules, "rule")}`;
  const lines = [`Before: ${size(audit.before)}`, `${audit.dryRun ? "Would be" : "After"}: ${size(audit.after)}`];
  if (audit.parts > 1) lines.push(`The specification was too large for one request and was read in ${audit.parts} parts, so overlap between two parts can have been missed.`);
  for (const [kind, title] of KINDS) {
    const mine = audit.corrections.filter((c) => c.kind === kind);
    if (mine.length > 0) lines.push(`${title} (${mine.length}):`, ...mine.flatMap(formatCorrection));
  }
  if (audit.questions.length > 0) lines.push(`Open questions (${audit.questions.length}):`, ...audit.questions.flatMap((q) => [`  ${q.title}: ${q.question}`, `    ${q.today}`, `    ${q.rules.join(", ")}${q.recorded ? `, ${audit.dryRun ? "would be recorded" : "recorded"} in ${q.document}` : ", recorded before"}`]));
  if (audit.suggestions.length > 0) lines.push(`Suggestions, left to you (${audit.suggestions.length}):`, ...audit.suggestions.map((s) => `  ${s.addresses.join(", ")}: ${s.suggestion} (${s.reason})`));
  if (audit.dropped.length > 0) lines.push(`Not carried out (${audit.dropped.length}):`, ...audit.dropped.map((d) => `  ${d.kind} ${d.addresses.join(", ")}: ${d.why}`));
  if (audit.notes.length > 0) lines.push("Notes:", ...audit.notes.map((n) => `  ${n}`));
  return lines;
}

export function formatAuditReport(report: AuditReport): string {
  if (report.outcome === "empty") return "The specification has no rules to audit. Nothing was sent to a model.\n";
  const lines: string[] = [];
  if (report.outcome === "offline" || (report.outcome === "declined" && report.audit === null)) lines.push(`Nothing was sent to a model: ${report.reason}.`);
  else if (report.outcome === "dry-run") lines.push("Dry run: nothing was written.");
  else if (report.outcome === "cancelled") lines.push("Stopped on request. What was written before stays.");
  else if (report.outcome === "unchanged" && report.audit?.dropped.length === 0 && report.audit.suggestions.length === 0) lines.push("Nothing needed correcting. Nothing was written.");
  else if (report.outcome !== "corrected") lines.push(`Nothing was corrected${report.reason === null ? "" : `: ${report.reason}`}.`);
  if (report.audit !== null) lines.push(...formatAudit(report.audit));
  for (const e of report.errors) lines.push(`Error: ${e.subject === null ? "" : `${e.subject}: `}${e.message}`);
  for (const file of report.filesWritten) lines.push(`Wrote: ${file}`);
  if (report.outcome === "dry-run" && report.diff !== "") lines.push("", report.diff.trimEnd(), "");
  if (report.audit?.undo) lines.push("To put everything back as it was: speckeeper audit --undo");
  const { usage } = report;
  const cost = usage === null ? "nothing was sent" : `${plural(usage.requests, "request")}, cost ${usage.costUsd === null ? "unknown" : `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}`}`;
  lines.push(`Model: ${report.model} (${report.provider}), ${cost}`, `Run: ${report.runId}`);
  return printable(lines.join("\n") + "\n");
}

export function formatUndoReport(report: UndoAuditReport): string {
  const files = [...report.filesRestored.map((f) => `  ${f}`), ...report.filesDeleted.map((f) => `  ${f} (created by the audit, so ${report.outcome === "undone" ? "deleted" : "to be deleted"})`)];
  if (report.outcome === "undone") return printable([`Put back as before audit ${report.undoneRunId}:`, ...files, `Run: ${report.runId}`, ""].join("\n"));
  if (report.outcome === "dry-run") return printable(["Dry run: nothing was written. To be put back:", ...files, "", report.diff].join("\n"));
  return printable(`Nothing was put back: ${report.reason}.\n${report.runId === null ? "" : `Run: ${report.runId}\n`}`);
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, offline: { type: "boolean", default: false }, model: { type: "string" }, undo: { type: "boolean", default: false } },
    allowPositionals: false,
    strict: true,
  });
  const { json } = values;
  if (values.undo && (values.offline || values.model !== undefined)) throw new UsageError("--undo asks no model, so it takes neither --offline nor --model");
  const project = await resolveProject(io.cwd);
  const confirmWrite = writeOptions(io, values).confirm!;
  if (values.undo) {
    const report = await undoAudit(project, { yes: values.yes, dryRun: values["dry-run"] }, { confirmWrite });
    io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatUndoReport(report));
    return report.ok ? EXIT_OK : EXIT_FAILED;
  }

  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  let report: AuditReport;
  try {
    report = await auditSpec(
      project,
      { yes: values.yes, dryRun: values["dry-run"], offline: values.offline, model: values.model, allowDirty: values["allow-dirty"], args: [...args], signal: stop.signal },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          if (event.type === "plan" && !(json && values.yes)) io.stderr(`Plan: read ${plural(event.plan.documents.length, "document")} with ${plural(event.plan.rules, "rule")} in ${plural(event.plan.requests, "request")}\n${formatPreview(event.preview)}`);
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
  io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatAuditReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const auditCommand: Command = {
  name: "audit",
  usage: "speckeeper audit [--yes] [--dry-run] [--offline] [--model <name>] [--allow-dirty] [--json] | --undo [--yes] [--dry-run] [--json]",
  summary: "have a model read the whole specification at once and correct overlap, misplaced rules, rules about nothing in the product and contradictions; --undo puts the files back",
  run,
};
