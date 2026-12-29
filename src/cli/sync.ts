import { formatPreview } from "../model/index.ts";
import { syncCommits } from "../pipeline/index.ts";
import type { SyncPlan, SyncReport } from "../pipeline/index.ts";
import type { OutboundPreview } from "../runs/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { commitName, indented, plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags } from "./write.ts";

/** The range, the documents it touches and the estimated cost a person sees before anything is sent (GIT-08, PRV-02). */
export function formatSyncPlan(plan: SyncPlan, preview: OutboundPreview): string {
  const { changed } = plan;
  const where = plan.branch === null ? "the detached HEAD" : `branch ${plan.branch}`;
  const how = plan.start === "from" ? ", as given with --from" : plan.start === "inherited" ? ", the last synced commit of the branch this one grew from" : "";
  const lines = [`Plan: ${where}, ${commitName(plan.range.from)}${how} to ${commitName(plan.range.to)}: ${plural(plan.commits, "commit")}, ${plural(changed.files, "file")} changed`];
  for (const d of plan.documents) {
    const notes = [`${plural(d.files.length, "changed file")}`, `${plural(d.candidates, "rule")} to check`, ...(d.mentioned.length > 0 ? [`${d.mentioned.join(", ")} named in the change`] : [])];
    lines.push(`  ${d.id} (${d.path}): ${d.skipped === null ? notes.join(", ") : `skipped, ${d.skipped}`}`);
  }
  if (plan.documents.length === 0) lines.push("  No document covers the changed code.");
  const never = [
    ...(changed.specs > 0 ? [`${plural(changed.specs, "spec or state file")} skipped`] : []),
    ...(changed.excluded > 0 ? [`${changed.excluded} excluded by the project`] : []),
    ...(changed.ignored > 0 ? [`${changed.ignored} matched by .gitignore`] : []),
    ...(changed.notSource > 0 ? [`${changed.notSource} that are not source`] : []),
    ...(changed.binary > 0 ? [`${plural(changed.binary, "binary file")} not analyzed`] : []),
  ];
  if (never.length > 0) lines.push(`Not sent: ${never.join(", ")}`);
  const sending = plan.documents.some((d) => d.skipped === null);
  return printable(lines.join("\n") + "\n" + (sending ? formatPreview(preview) : ""));
}

function cost(report: SyncReport): string {
  const { usage } = report;
  if (usage === null) return "nothing was sent";
  const price = usage.costUsd !== null ? `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}` : usage.costAtLeastUsd === null ? "unknown" : `unknown, at least $${usage.costAtLeastUsd.toFixed(4)}`;
  return `${plural(usage.requests, "request")}, cost ${price}`;
}

const MAX_LISTED = 20;

/** The end of a sync (REV-04): what was written, what was raised, what was left out, and where the checkpoint is. */
export function formatSyncReport(report: SyncReport): string {
  const lines: string[] = [];
  const list = (title: string, items: readonly string[]): void => {
    if (items.length === 0) return;
    lines.push(`${title}:`, ...items.slice(0, MAX_LISTED).map((i) => `  ${i}`));
    if (items.length > MAX_LISTED) lines.push(`  and ${items.length - MAX_LISTED} more${report.runId === null ? "" : `; \`speckeeper runs ${report.runId}\` lists them all`}`);
  };
  const all = <T>(pick: (d: SyncReport["documents"][number]) => readonly T[]): T[] => report.documents.flatMap(pick);
  const sentence = (text: string | null): string => (text === null ? "" : `${text[0]!.toUpperCase()}${text.slice(1)}.`);
  const { outcome } = report;
  if (outcome === "baseline" || outcome === "up-to-date") lines.push(sentence(report.reason));
  if (outcome === "gap") lines.push(`Gap: ${report.reason}.`);
  if (outcome === "offline" || outcome === "declined") lines.push(`Nothing was sent to a model: ${report.reason ?? "it was not approved"}.`);
  if (outcome === "paused") lines.push(`Paused: ${report.reason}.`);
  if (outcome === "cancelled") lines.push("Stopped on request. What was written before stays.");
  if (outcome === "not-analyzed") lines.push(`Not analyzed: ${report.reason}.`);
  if (outcome === "dry-run") lines.push("Dry run: nothing was written.");
  if (report.range?.from) lines.push(`Range: ${commitName(report.range.from)} to ${commitName(report.range.to)}${report.plan ? `, ${plural(report.plan.commits, "commit")}` : ""}`);

  for (const d of all((x) => x.disputed)) {
    lines.push(`Dispute: ${d.address}`, `    Before: ${d.before}`, `    After: ${d.after}`, `    Changed in ${commitName(d.commit)}, ${d.path}`);
    if (d.hunk !== "") lines.push(indented(d.hunk, "      "));
    lines.push(d.proposed === null ? "    Proposed: none, the behavior was removed" : `    Proposed: ${d.proposed.text}`);
    lines.push("    Resolve with one of:", ...["--regression", "--intended", "--dismiss <reason>"].map((way) => `      speckeeper resolve ${d.address} ${way}`));
  }
  list("Disputes that now describe a newer change", all((x) => x.updated).map((d) => `${d.address}: ${d.after}`));
  list("Cleared because the code does what the rule says again", all((x) => x.restored).map((r) => `${r.address}${r.was === "regression" ? " (was a known regression)" : " (was disputed)"}`));
  list("Not raised again because the change was dismissed", all((x) => x.suppressed).map((s) => `${s.address}: ${s.reason}`));
  list("Requirements this change implements, now citing its lines", all((x) => x.implemented));
  list("Left as they are", all((x) => x.leftAlone).map((s) => `${s.address}: ${s.reason}`));
  list("Documents", report.documents.filter((d) => d.message !== null || (d.state !== "written" && d.state !== "unchanged")).map((d) => `${d.id}: ${d.state}${d.message === null ? "" : `, ${d.message}`}`));
  list("New behavior the document already records", all((x) => x.matched.map((m) => `${x.id}#${m.rule}: ${m.text}`)));
  list("Held back because a person rejected them", all((x) => x.held.map((s) => `${x.id} [${s.prefix}] ${s.text}`)));
  list("Test references dropped", all((x) => x.droppedTests.map((t) => `${t.rule}: ${t.test.name}: ${t.reason}`)));
  list("Not analyzed", report.notAnalyzed.map((n) => `${n.what}: ${n.reason}`));
  list("Errors", report.errors.map((e) => `${e.subject === null ? "" : `${e.subject}: `}${e.message}`));
  if (report.uncovered.length > 0) {
    list(`Paths no document covers (${report.uncovered.length})`, report.uncovered);
    lines.push(`  Document them with: ${report.documentCommand}`);
  }
  const { checkpoint } = report;
  lines.push(
    checkpoint.advanced
      ? `Last synced: ${commitName(checkpoint.after)}${report.branch === null ? "" : ` on ${report.branch}`}`
      : `Last synced: ${checkpoint.before === null ? "never" : `${commitName(checkpoint.before)}, unchanged`}`,
  );
  if (report.runId !== null) lines.push(`Model: ${report.model} (${report.provider}), ${cost(report)}`, `Run: ${report.runId}`);
  const wrote = report.runId !== null && outcome !== "baseline" && outcome !== "gap";
  return printable((wrote ? formatWriteSummary(report.write) : "") + lines.filter((l) => l !== "").join("\n") + "\n");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, from: { type: "string" }, baseline: { type: "boolean", default: false }, offline: { type: "boolean", default: false }, model: { type: "string" } },
    allowPositionals: false,
    strict: true,
  });
  if (values.from !== undefined && values.baseline) throw new UsageError("give --from or --baseline, not both");
  if (values.from !== undefined && (values.from === "" || values.from.startsWith("-"))) throw new UsageError("--from takes a commit, such as a branch, a tag or a commit ID");
  const project = await resolveProject(io.cwd);
  const json = values.json;
  const flags = [
    ...(values.from === undefined ? [] : [`--from=${values.from}`]),
    ...(values.baseline ? ["--baseline"] : []),
    ...(values.yes ? ["--yes"] : []),
    ...(values["dry-run"] ? ["--dry-run"] : []),
    ...(values.offline ? ["--offline"] : []),
    ...(values["allow-dirty"] ? ["--allow-dirty"] : []),
    ...(values.model === undefined ? [] : [`--model=${values.model}`]),
  ];

  // Ctrl-C stops the run between documents, and the request under way (UI-06).
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  let report: SyncReport;
  try {
    report = await syncCommits(
      project,
      { from: values.from, baseline: values.baseline, yes: values.yes, dryRun: values["dry-run"], offline: values.offline, allowDirty: values["allow-dirty"], model: values.model, args: flags, signal: stop.signal },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          // With --json and --yes nobody is asked, so stderr stays quiet too.
          if (event.type === "plan" && !(json && values.yes)) io.stderr(formatSyncPlan(event.plan, event.preview));
          if (event.type === "document" && event.document.state === "running" && !json) io.stderr(`Syncing ${event.document.id} (${event.index + 1} of ${event.total})\n`);
        },
        approve: async () => {
          if (io.ask) return io.ask("Send this change to the model?");
          io.stderr("Nothing was sent. Pass --yes to send this change.\n");
          return false;
        },
      },
    );
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
  io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatSyncReport(report));
  return report.ok || report.outcome === "up-to-date" ? EXIT_OK : EXIT_FAILED;
}

export const syncCommand: Command = {
  name: "sync",
  usage: "speckeeper sync [--from <commit>] [--baseline] [--yes] [--dry-run] [--offline] [--model <name>] [--allow-dirty] [--json]",
  summary: "update specs from the commits since the last sync: rewrites observed rules, disputes confirmed ones",
  run,
};
