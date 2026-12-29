import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { formatPreview } from "../model/index.ts";
import { PICK_MODEL, documentCode, pathsFor, pickFolders } from "../pipeline/index.ts";
import type { DocumentPlan, DocumentReport, PickReport } from "../pipeline/index.ts";
import type { OutboundPreview } from "../runs/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { commitName, plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

/** The documents, file counts and estimated cost a person sees before anything is sent (NEW-02). */
export function formatPlan(plan: DocumentPlan, preview: OutboundPreview): string {
  const sending = plan.documents.filter((d) => d.skipped === null);
  const files = sending.reduce((n, d) => n + d.files.length, 0);
  const lines = [`Plan: ${plural(sending.length, "document")} from ${plural(files, "file")} at ${plan.tracked ? commitName(plan.revision) : "an unknown revision, because this folder is not in a Git repository"}`];
  for (const d of plan.documents) {
    const what = d.existing ? `${d.existing.id} (${d.existing.path}), which covers ${d.paths.join(", ")}` : `a new document for ${d.paths.join(", ")}`;
    const notes = [
      plural(d.files.length, "file"),
      ...(d.filesLeftOut > 0 ? [`${d.filesLeftOut} left out`] : []),
      ...(d.knownRules > 0 ? [`${plural(d.knownRules, "rule")} recorded already`] : []),
    ];
    lines.push(`  ${what}: ${d.skipped === null ? notes.join(", ") : `skipped, ${d.skipped}`}`);
    if (d.uncommitted && d.skipped === null) lines.push(`    ${d.existing!.path} has uncommitted changes, so new rules for it will be skipped; commit it or pass --allow-dirty`);
  }
  const { excluded, ignored, notSource } = plan.leftOut;
  if (excluded + ignored + notSource > 0) lines.push(`Never read: ${plural(excluded, "file")} excluded by the project, ${ignored} matched by .gitignore, ${notSource} that are not source (dot files, lock files, bundles)`);
  return printable(lines.join("\n") + "\n" + formatPreview(preview));
}

function cost(report: DocumentReport): string {
  const { usage } = report;
  if (usage === null) return "nothing was sent";
  const price = usage.costUsd !== null ? `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}` : usage.costAtLeastUsd === null ? "unknown" : `unknown, at least $${usage.costAtLeastUsd.toFixed(4)}`;
  return `${plural(usage.requests, "request")}, cost ${price}`;
}

const MAX_LISTED = 20;

/** The end of a run (NEW-06, REV-04): what was written, what was dropped or left out, and what is worth a decision. */
export function formatDocumentReport(report: DocumentReport): string {
  const lines: string[] = [];
  const list = (title: string, items: readonly string[]): void => {
    if (items.length === 0) return;
    lines.push(`${title}:`, ...items.slice(0, MAX_LISTED).map((i) => `  ${i}`));
    if (items.length > MAX_LISTED) lines.push(`  and ${items.length - MAX_LISTED} more; \`speckeeper runs ${report.runId}\` lists them all`);
  };
  if (report.outcome === "offline" || report.outcome === "declined") lines.push(`Nothing was sent to a model: ${report.reason ?? "it was not approved"}.`);
  if (report.outcome === "cancelled") lines.push("Stopped on request. What was written before stays.");
  if (report.outcome === "not-analyzed") lines.push(`Not analyzed: ${report.reason}.`);
  if (report.outcome === "dry-run") lines.push("Dry run: nothing was written.");
  const name = (d: DocumentReport["documents"][number]): string => d.id ?? d.key;
  list("Documents", report.documents.filter((d) => d.state !== "written" || d.message !== null).map((d) => `${name(d)}: ${d.state === "unchanged" ? "nothing new" : d.state}${d.message === null ? "" : `, ${d.message}`}`));
  list(
    "Recorded already and left as they are",
    report.documents.flatMap((d) => d.matched.map((m) => `${name(d)}#${m.rule}${m.by === "text" ? "" : m.by === "recorded-text" ? ` (as the tool worded it before it was edited): ${m.text}` : ` (same prefix and citation, other words): ${m.text}`}`)),
  );
  list(
    "Held back because a person rejected them",
    report.documents.flatMap((d) => d.suppressed.map((s) => `${name(d)} [${s.prefix}] ${s.text} (${s.rejected === null ? "rejected" : `rejected as ${s.rejected}`}, ${s.by === "same-text" ? "same text" : "same prefix and lines, other words"})`)),
  );
  list("Test references dropped", report.documents.flatMap((d) => d.droppedTests.map((t) => `${t.rule}: ${t.test.name}: ${t.reason}`)));
  list("Not analyzed", report.notAnalyzed.map((n) => `${n.what}: ${n.reason}`));
  list("Errors", report.errors.map((e) => `${e.subject === null ? "" : `${e.subject}: `}${e.message}`));
  if (report.worthConfirming.length > 0) {
    lines.push(`Worth confirming (${report.worthConfirming.length}):`, ...report.worthConfirming.flatMap((r) => [`  ${r.address} (${r.path}:${r.line}) ${r.text}`, `    Why: ${r.reason}`]));
  }
  lines.push(`Model: ${report.model} (${report.provider}), ${cost(report)}`, `Run: ${report.runId}`);
  return printable(formatWriteSummary(report.write) + lines.join("\n") + "\n");
}

/** A path as typed, relative to where it was typed, as one relative to the project root. */
function projectPath(projectRoot: string, cwd: string, given: string): string {
  const absolute = resolve(cwd, given);
  const path = relative(projectRoot, absolute);
  if (path.startsWith("..") || isAbsolute(path)) throw new UsageError(`${given} is not inside the project at ${projectRoot}`);
  if (!existsSync(join(projectRoot, path))) throw new UsageError(`there is no ${given}`);
  return path === "" ? "." : path.split(sep).join("/");
}

/** What the model chose and why, before the plan for it is shown. */
export function formatPick(pick: PickReport): string {
  const lines = [pick.about, `Chosen (${pick.picks.length} of ${pick.documents.length}):`, ...pick.picks.map((p) => `  ${p.key}: ${p.reason}`), `Left out: ${pick.leftOut}`, ""];
  return printable(lines.join("\n"));
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, offline: { type: "boolean", default: false }, pick: { type: "boolean", default: false }, model: { type: "string" }, "max-rules": { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const maxRules = values["max-rules"] === undefined ? undefined : Number(values["max-rules"]);
  if (maxRules !== undefined && (!/^\d+$/.test(values["max-rules"]!) || maxRules < 1 || maxRules > 50)) throw new UsageError("--max-rules must be a whole number from 1 to 50");
  if (values.pick && positionals.length > 0) throw new UsageError("--pick chooses among all the project's folders; leave it out to name them yourself");
  if (values.pick && values.offline) throw new UsageError("--pick asks a model, which --offline rules out");
  const project = await resolveProject(io.cwd);
  let paths = positionals.map((p) => projectPath(project.projectRoot, io.cwd, p));
  const json = values.json;
  const write = writeOptions(io, values);

  const flags = [
    ...(values.yes ? ["--yes"] : []),
    ...(values["dry-run"] ? ["--dry-run"] : []),
    ...(values.offline ? ["--offline"] : []),
    ...(values["allow-dirty"] ? ["--allow-dirty"] : []),
    ...(values.model === undefined ? [] : [`--model=${values.model}`]),
    ...(maxRules === undefined ? [] : [`--max-rules=${maxRules}`]),
  ];

  // Ctrl-C stops the run between documents, and the request under way (UI-06).
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  let report: DocumentReport;
  try {
    if (values.pick) {
      const pick = await pickFolders(
        project,
        { signal: stop.signal },
        {
          started: (_, notices) => {
            for (const notice of notices) io.stderr(`speckeeper: ${notice}\n`);
          },
          approve: async ({ folders, files, preview }) => {
            const cost = preview.estimatedCostUsd === null ? "cost unknown" : `about $${preview.estimatedCostUsd.toFixed(2)} at list price`;
            if (!(json && values.yes)) io.stderr(`To choose what to document, ${PICK_MODEL} is sent the names of ${plural(folders, "folder")} and their ${plural(files, "file")}, and nothing that is in them (${cost}).\n`);
            if (values.yes) return true;
            if (io.ask) return io.ask("Send these names to the model?");
            io.stderr("Nothing was sent. Pass --yes to send them.\n");
            return false;
          },
        },
      );
      if (pick.outcome !== "picked" || pick.picks.length === 0) {
        io.stderr(printable(`speckeeper: no folder was chosen: ${pick.reason ?? pick.leftOut}\n`));
        return EXIT_FAILED;
      }
      if (!(json && values.yes)) io.stderr(formatPick(pick));
      paths = pathsFor(pick.documents, new Set(pick.picks.map((p) => p.key)));
    }
    report = await documentCode(
      project,
      {
        paths,
        yes: values.yes,
        dryRun: values["dry-run"],
        offline: values.offline,
        allowDirty: values["allow-dirty"],
        model: values.model,
        maxRules,
        // As recorded, paths are relative to the project, wherever the command was typed.
        args: [...paths, ...flags],
        signal: stop.signal,
      },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          // With --json and --yes nobody is asked, so stderr stays quiet too.
          if (event.type === "plan" && !(json && values.yes)) io.stderr(formatPlan(event.plan, event.preview));
          if (event.type === "document" && event.document.state === "running" && !json) io.stderr(`Documenting ${event.document.id ?? event.document.key} (${event.index + 1} of ${event.total})\n`);
        },
        approve: async () => {
          if (io.ask) return io.ask("Send these files to the model?");
          io.stderr("Nothing was sent. Pass --yes to send these files.\n");
          return false;
        },
        ...(write.confirm ? { confirmWrite: write.confirm } : {}),
      },
    );
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
  io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatDocumentReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const documentCommand: Command = {
  name: "document",
  usage: "speckeeper document [paths] [--pick] [--yes] [--dry-run] [--offline] [--model <name>] [--max-rules <n>] [--allow-dirty] [--json]",
  summary: "write observed rules, with evidence, from code and tests; shows what would be sent first",
  run,
};
