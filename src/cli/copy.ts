import { DISPUTED_SIDES, copyRequirements } from "../requirements/index.ts";
import type { CopyReport, DisputedSide } from "../requirements/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject, track, trackedLine } from "./project.ts";
import { plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatCopyReport(report: CopyReport): string {
  const lines: string[] = [];
  const dry = report.outcome === "dry-run";
  const copied = report.documents.filter((d) => d.state === "copied");
  const rules = copied.reduce((n, d) => n + d.rules.length, 0);
  if (report.message !== null) lines.push(`${report.outcome === "refused" ? "Not copied" : "Nothing copied"}: ${report.message}`);
  if (copied.length > 0) {
    const d = report.destination;
    if (d.initialized) lines.push(`${dry ? "Would set up" : "Set up"} project ${d.projectId} in ${d.projectRoot}, specs under ${d.specRoot}/.`);
    lines.push(`${dry ? "Would copy" : "Copied"} ${plural(copied.length, "document")} with ${plural(rules, "rule")} into ${d.projectRoot}. Every rule arrives confirmed and not implemented; no evidence was copied.`);
    const observed = copied.flatMap((x) => x.wasObserved);
    if (observed.length > 0) lines.push("Observed in the source, confirmed here:", ...observed.map((a) => `  ${a}`));
  }
  if (report.replaced.length > 0) lines.push("Disputed in the source, replaced by what the dispute proposed:", ...report.replaced.map((r) => `  ${r.from} -> ${r.to}`));
  if (report.held.length > 0) lines.push("Held back, not copied:", ...report.held.map((h) => `  ${h.address}: ${h.reason}`));
  const skipped = report.documents.filter((d) => d.state === "skipped");
  if (skipped.length > 0) lines.push("Documents skipped:", ...skipped.map((d) => `  ${d.from}: ${d.reason}`));
  if (!dry && copied.length > 0) lines.push("Nothing was committed. Run `speckeeper check` and `speckeeper requirements` in the destination.");
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({ args: [...args], options: { ...WRITE_FLAGS, to: { type: "string" }, disputed: { type: "string", default: "hold" } }, allowPositionals: false, strict: true });
  if (values.to === undefined || values.to.trim() === "") throw new UsageError("name the destination folder with --to");
  if (!(DISPUTED_SIDES as readonly string[]).includes(values.disputed)) throw new UsageError(`--disputed must be one of ${DISPUTED_SIDES.join(", ")}`);
  const { allowDirty: _, ...options } = writeOptions(io, values);
  const report = await copyRequirements(await resolveProject(io.cwd), { to: values.to, cwd: io.cwd, disputed: values.disputed as DisputedSide }, options);
  const line = report.outcome === "copied" ? trackedLine(track(io, report.destination.projectRoot)) : null;
  if (line !== null && !values.json) io.stderr(printable(`${line}\n`));
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatCopyReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const copyCommand: Command = {
  name: "copy",
  usage: "speckeeper copy --to <folder> [--disputed hold|as-written|proposed] [--dry-run] [--yes] [--json]",
  summary: "copy this project's requirements into another folder as a new project: all confirmed, none implemented",
  run,
};
