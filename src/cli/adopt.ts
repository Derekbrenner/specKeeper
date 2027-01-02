import { adoptEdits } from "../authoring/index.ts";
import type { AdoptReport } from "../authoring/index.ts";
import { formatRepairs } from "../requirements/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { parseFlags } from "./write.ts";

export function formatAdoptReport(report: AdoptReport): string {
  const lines: string[] = [];
  const list = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push(`${title}:`, ...items.map((i) => `  ${i}`));
  };
  if (report.clean) lines.push("Nothing changed outside a run.");
  list("Documents new", report.documents.new);
  list("Documents edited", report.documents.edited);
  list("Documents gone", report.documents.removed);
  list("Rules new", report.rules.new);
  list("IDs allocated", report.rules.allocated.map((m) => `${m.from} -> ${m.to}`));
  list("Rules moved, with their evidence", report.rules.moved.map((m) => `${m.from} -> ${m.to}`));
  list("Rules reworded", report.rules.reworded);
  list("Rules gone", report.rules.removed);
  // What a marker changed in a file did. Run by a person, adopting it is that person's decision (NEW-08).
  const adopted = report.refused.length === 0 && report.runId !== null;
  const { relabeled } = report.rules;
  const confirmed = relabeled.filter((c) => c.to === "confirmed" && c.from === "observed");
  const settled = relabeled.filter((c) => c.from === "disputed");
  const other = relabeled.filter((c) => !confirmed.includes(c) && !settled.includes(c));
  if (adopted) {
    list("Rules confirmed by you, by deleting the marker in the file", confirmed.map((c) => c.address));
    list("Disputes settled by you, by changing the marker in the file", settled.map((c) => `${c.address}: now ${c.to}`));
    list("Labels changed in the file", other.map((c) => `${c.address}: ${c.from} -> ${c.to}`));
  } else {
    list("Labels changed in the file", relabeled.map((c) => `${c.address}: ${c.from} -> ${c.to}`));
  }
  list("Refused, because only a person confirms a rule or settles a dispute", report.refused.map((c) => `${c.address}: ${c.from} -> ${c.to}`));
  list("Now not implemented, with the code of the wording before kept", report.worklist.changed);
  list("Now listed as code to remove", report.worklist.toRemove);
  list("Not reconciled, left as it is", report.unreconciled.map((u) => `${u.evidence}: ${u.reason}${u.candidates.length > 0 ? `. Candidates: ${u.candidates.join(", ")}. Settle with --carry ${u.evidence}=<address>` : ""}`));
  list("Observed rules that cite no code", report.uncited);
  list("Errors", report.errors);
  lines.push(...formatRepairs(report));
  if (report.message !== null) lines.push(report.message);
  if (report.runId !== null) lines.push(`Run: ${report.runId}`);
  return printable(lines.join("\n") + "\n");
}

/**
 * `speckeeper adopt`: after spec files were edited directly, reconciles them
 * with their evidence and records the edits as one run. What the MCP tool
 * `adopt_edits` does.
 */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { json: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, carry: { type: "string", multiple: true, default: [] } },
    allowPositionals: false,
    strict: true,
  });
  const carry = values.carry.map((pair) => {
    const at = pair.lastIndexOf("=");
    if (at <= 0) throw new UsageError(`--carry takes <old address>=<new address>, not "${pair}"`);
    return { from: pair.slice(0, at), to: pair.slice(at + 1) };
  });
  const report = await adoptEdits(await resolveProject(io.cwd), carry.length > 0 ? { carry } : {}, { dryRun: values["dry-run"] });
  io.stdout(values.json ? JSON.stringify({ command: "adopt", ...report }, null, 2) + "\n" : formatAdoptReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const adoptCommand: Command = {
  name: "adopt",
  usage: "speckeeper adopt [--carry <old address>=<new address>]... [--dry-run] [--json]",
  summary: "after editing spec files directly: allocate IDs, carry the evidence of moved rules, record what changed as one run, and list what cannot be matched without guessing. A rule whose {observed} marker you deleted is confirmed by this, and listed",
  run,
};
