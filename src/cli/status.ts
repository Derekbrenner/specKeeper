import { formatSize } from "../documents/index.ts";
import { documentCommandFor } from "../pipeline/index.ts";
import { loadReview, strictFailures } from "../review/index.ts";
import type { DisputedRule, ReviewModel, ReviewRule } from "../review/index.ts";
import { EXIT_FAILED, EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { commitName, indented, plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

function dispute(rule: DisputedRule): string[] {
  const lines = [`  ${rule.address} (${rule.path}:${rule.line})`, `    Rule: ${rule.text}`];
  const d = rule.dispute;
  if (d === null) {
    lines.push("    What contradicts it is not recorded.");
  } else {
    lines.push(`    Before: ${d.before}`, `    After: ${d.after}`, `    Changed in ${commitName(d.commit)}, ${d.path}`);
    if (d.hunk !== "") lines.push(indented(d.hunk, "      "));
    if (d.proposed === null) lines.push("    Proposed: none, the behavior was removed");
    else {
      lines.push(`    Proposed${d.proposed.address === null ? "" : ` as ${d.proposed.address}`}: ${d.proposed.text}`);
      if (d.proposed.example !== null) lines.push(`      Example: ${d.proposed.example}`);
    }
  }
  return [...lines, "    Resolve with one of:", ...Object.values(rule.commands).map((c) => `      ${c}`)];
}

const brief = (r: ReviewRule): string => `  ${r.address} (${r.path}:${r.line}) ${r.text}`;

export function formatStatus(model: ReviewModel): string {
  const lines: string[] = [];
  const section = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push(title, ...items, "");
  };
  const { disputes, regressions, worthConfirming, awaitingReview, totals } = model;
  section(`Disputes (${disputes.length}):`, disputes.flatMap(dispute));
  if (disputes.length === 0) lines.push("No disputes.", "");
  section(`Known regressions (${regressions.length}):`, regressions.flatMap(dispute));
  section(
    `Worth confirming (${worthConfirming.length}):`,
    worthConfirming.flatMap((r) => [brief(r), `    Why: ${r.reason}`]),
  );
  if (model.reviewMode === "all") section(`Awaiting review (${awaitingReview.length}):`, awaitingReview.map(brief));

  type Counts = ReviewModel["totals"]["rules"];
  const counts = (c: Counts): string => {
    const base = `${c.confirmed} confirmed, ${c.observed} observed, ${c.disputed} disputed`;
    return model.reviewMode === "all" ? `${base}, ${c.awaitingReview} awaiting review` : base;
  };
  section("Rules by document:", [
    ...model.documents.map((d) => `  ${d.id ?? d.path}: ${counts(d.rules)}`),
    `  Total in ${plural(totals.documents, "document")}: ${counts(totals.rules)}`,
  ]);
  if (model.sizes.documents.length > 0) {
    const { sizes } = model;
    section(`Size by document (tokens are estimates: characters divided by ${sizes.charactersPerToken}):`, [
      ...sizes.documents.map((d) => `  ${d.id ?? d.path}: ${formatSize(d.size)}`),
      `  Total in ${plural(sizes.documents.length, "document")}: ${formatSize(sizes.total)}`,
    ]);
  }
  section(`Edited by hand and still marked observed (${model.handEdited.length}):`, model.handEdited.flatMap((r) => [brief(r), `    Confirm it with: speckeeper confirm ${r.address}`]));
  if (model.uncoveredPaths !== null && model.uncoveredPaths.length > 0) {
    section(`Paths no document covers (${model.uncoveredPaths.length}):`, [...model.uncoveredPaths.map((p) => `  ${p}`), `  Document them with: ${documentCommandFor(model.uncoveredPaths)}`]);
  }
  section(`Errors that may hide rules, see speckeeper check (${model.problems.length}):`, model.problems.map((p) => `  ${p.path}:${p.line}: ${p.message}`));
  lines.push(
    ...(model.uncoveredPaths === null ? ["Uncovered paths: not known until sync has run"] : []),
    `Last synced: ${model.lastSyncedCommit === null ? "never" : commitName(model.lastSyncedCommit)}`,
    "Provider requests: 0",
  );
  return printable(lines.join("\n") + "\n");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { json: { type: "boolean", default: false }, strict: { type: "boolean", default: false } },
    allowPositionals: false,
    strict: true,
  });
  const model = await loadReview(await resolveProject(io.cwd));
  io.stdout(values.json ? JSON.stringify(model, null, 2) + "\n" : formatStatus(model));
  const failures = values.strict ? strictFailures(model) : [];
  if (failures.length === 0) return EXIT_OK;
  io.stderr(`speckeeper: status --strict: ${failures.join(", ")}\n`);
  return EXIT_FAILED;
}

export const statusCommand: Command = {
  name: "status",
  usage: "speckeeper status [--strict] [--json]",
  summary: "disputes, rules worth confirming and counts; --strict fails while any wait",
  run,
};
