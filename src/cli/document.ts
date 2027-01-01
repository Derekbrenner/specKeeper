import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { formatPreview } from "../model/index.ts";
import type { SetAside } from "../pipeline/plan.ts";
import { PICK_MODEL, documentCode, pathsFor, pickFolders, refuseInterrupted } from "../pipeline/index.ts";
import type { DocumentPlan, DocumentReport, PickReport } from "../pipeline/index.ts";
import type { ImportClosing, ImportStep, OutboundPreview } from "../runs/index.ts";
import { acquireLock, formatWriteSummary } from "../write/index.ts";
import { formatAudit } from "./audit.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject, track, trackedLine } from "./project.ts";
import { commitName, plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

const MAX_LISTED = 20;

/** The documents, file counts and estimated cost a person sees before anything is sent (NEW-02). */
export function formatPlan(plan: DocumentPlan, preview: OutboundPreview): string {
  const sending = plan.documents.filter((d) => d.skipped === null);
  const files = sending.reduce((n, d) => n + d.files.length, 0);
  const lines = [`Plan: ${plural(sending.length, "document")} from ${plural(files, "file")} at ${plan.tracked ? commitName(plan.revision) : "an unknown revision, because this folder is not in a Git repository"}`];
  for (const d of plan.documents) {
    const about = d.feature === null ? "" : `${d.feature}: `;
    const what = d.existing ? `${d.existing.id} (${d.existing.path}), which covers ${d.paths.join(", ")}` : `a new document for ${d.paths.join(", ")}`;
    const notes = [
      `${plural(d.files.length, "file")}${d.requests > 1 ? ` in ${d.requests} requests` : ""}`,
      ...(d.filesLeftOut > 0 ? [`${d.filesLeftOut} left out`] : []),
      ...(d.knownRules > 0 ? [`${plural(d.knownRules, "rule")} recorded already`] : []),
    ];
    lines.push(`  ${about}${what}: ${d.skipped === null ? notes.join(", ") : `skipped, ${d.skipped}`}`);
    if (d.uncommitted && d.skipped === null) lines.push(`    ${d.existing!.path} has uncommitted changes, so new rules for it will be skipped; commit it or pass --allow-dirty`);
  }
  const values = plan.implementation;
  if (values !== null) {
    lines.push(`  Exact values, such as ports and setting names, go to ${values.id} (${values.path})${values.existing ? "" : ", which is created when there are any"}`);
    if (values.uncommitted) lines.push(`    ${values.path} has uncommitted changes, so new rules for it will be skipped; commit it or pass --allow-dirty`);
  }
  lines.push(...closingLines(plan, preview.steps ?? []));
  lines.push(...asideLines(plan.setAside));
  const { excluded, ignored, notSource } = plan.leftOut;
  if (excluded + ignored + notSource > 0) lines.push(`Never read: ${plural(excluded, "file")} excluded by the project, ${ignored} matched by .gitignore, ${notSource} that are not source (dot files, lock files, bundles)`);
  return printable(lines.join("\n") + "\n" + formatPreview(preview));
}

const dollars = (cost: number | null): string => (cost === null ? "cost unknown" : `about $${cost.toFixed(2)} at list price`);
const figures = (s: Pick<ImportStep, "requests" | "estimatedCostUsd"> & { readonly estimatedTokens: number | null }): string => `${plural(s.requests, "request")}, ${s.estimatedTokens === null ? "an unknown number of" : `about ${s.estimatedTokens}`} input tokens, ${dollars(s.estimatedCostUsd)}`;

/** What an import does once its files are read, each step with its share of the estimate (NEW-17, NEW-19). */
function closingLines(plan: DocumentPlan, steps: readonly ImportStep[]): string[] {
  const { closing } = plan;
  if (closing === null) return [];
  const { product, overviewLeftOut, auditLeftOut } = closing;
  const share = (name: ImportStep["name"], leftOut: string | null): string => {
    const step = steps.find((s) => s.name === name);
    return step ? `${figures(step)} (an estimate: ${step.basis})` : `left out, ${leftOut ?? "because nothing can be sent"}`;
  };
  const writing = steps.find((s) => s.name === "writing");
  const what = product.existing ? `The decisions (${product.id ?? product.path} exists and stays as it is)` : `The product document ${product.id} (${product.path}) and the decisions`;
  return [
    ...(writing ? [`Writing the documents once their files are read, part of the estimate below: ${figures(writing)} (an estimate: ${writing.basis})`] : []),
    "Last steps, part of the estimate below:", `  ${overviewLeftOut === null ? what : "The product document and the decisions"}: ${share("overview", overviewLeftOut)}`, `  Audit of the whole specification: ${share("audit", auditLeftOut)}`];
}

/** How the last steps ended, and what the audit did. */
function closingReport(report: DocumentReport, closing: ImportClosing): string[] {
  const { product, decisions } = closing;
  const lines: string[] = [];
  const why = (text: string | null): string => (text === null ? "" : `: ${text}`);
  const SAID = { written: "written", existing: "exists and was left as it is", "dry-run": "would be written", skipped: "not written", failed: "not written" } as const;
  if (product === null && decisions.length === 0) lines.push(`Product document and decisions: ${closing.overview.outcome}${why(closing.overview.reason)}`);
  if (product !== null) lines.push(`Product document: ${product.id ?? product.path} (${product.path}), ${SAID[product.state]}${why(product.message)}`);
  if (product?.state === "existing" && closing.overview.outcome !== "unchanged" && closing.overview.outcome !== "written" && closing.overview.outcome !== "dry-run") lines.push(`Decisions: ${closing.overview.outcome}${why(closing.overview.reason)}`);
  if (decisions.length > 0) lines.push(`Decisions (${decisions.length}${closing.decisionsDocument === null ? "" : `, in ${closing.decisionsDocument}`}):`, ...decisions.map((d) => `  ${d.title}: ${d.state === "existing" ? SAID.existing : `${d.state === "written" ? "" : `${SAID[d.state]}${why(d.message)}. `}Why: ${d.why}`}`));
  const done = closing.audit.outcome === "corrected" || closing.audit.outcome === "unchanged";
  lines.push(`Audit: ${closing.audit.outcome}${done && closing.audit.reason?.startsWith("unchanged: ") ? `, ${closing.audit.reason.slice("unchanged: ".length)}` : why(closing.audit.reason)}`);
  if (report.audit !== null) lines.push(...formatAudit(report.audit).map((l) => `  ${l}`));
  const step = report.preview?.steps?.find((s) => s.name === "audit");
  if (step?.actual && (step.actual.estimatedTokens ?? 0) > step.estimatedTokens * MUCH_MORE) lines.push(`  It read more than was estimated for it when the import was approved: ${figures(step.actual)}, instead of ${figures(step)}.`);
  if (report.audit?.undo) lines.push("  To put everything back as it was before the audit: speckeeper audit --undo");
  return lines;
}
/** From here on the audit's real size is worth a word beside the approved one. */
const MUCH_MORE = 1.25;

/** What the plan leaves out and why (NEW-18), each folder once. */
function asideLines(aside: readonly SetAside[]): string[] {
  if (aside.length === 0) return [];
  const more = aside.length - MAX_LISTED;
  return [`Left out (${plural(aside.reduce((n, a) => n + a.files, 0), "file")}):`, ...aside.slice(0, MAX_LISTED).map((a) => `  ${a.path}: ${a.reason}`), ...(more > 0 ? [`  and ${more} more`] : [])];
}

function cost(report: DocumentReport): string {
  const { usage } = report;
  if (usage === null) return "nothing was sent";
  const price = usage.costUsd !== null ? `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}` : usage.costAtLeastUsd === null ? "unknown" : `unknown, at least $${usage.costAtLeastUsd.toFixed(4)}`;
  return `${plural(usage.requests, "request")}, cost ${price}`;
}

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
    report.documents.flatMap((d) => d.matched.map((m) => `${m.doc ?? name(d)}#${m.rule}${m.by === "text" ? "" : m.by === "recorded-text" ? ` (as the tool worded it before it was edited): ${m.text}` : ` (same prefix and citation, other words): ${m.text}`}`)),
  );
  list(
    "Held back because a person rejected them",
    report.documents.flatMap((d) => d.suppressed.map((s) => `${name(d)} [${s.prefix}] ${s.text} (${s.rejected === null ? "rejected" : `rejected as ${s.rejected}`}, ${s.by === "same-text" ? "same text" : "same prefix and lines, other words"})`)),
  );
  if (report.closing !== null) lines.push(...closingReport(report, report.closing));
  list("Test references dropped", report.documents.flatMap((d) => d.droppedTests.map((t) => `${t.rule}: ${t.test.name}: ${t.reason}`)));
  list("Not analyzed", report.notAnalyzed.map((n) => `${n.what}: ${n.reason}`));
  lines.push(...coverageLines(report.coverage));
  list("Errors", report.errors.map((e) => `${e.subject === null ? "" : `${e.subject}: `}${e.message}`));
  if (report.worthConfirming.length > 0) {
    lines.push(`Worth confirming (${report.worthConfirming.length}):`, ...report.worthConfirming.flatMap((r) => [`  ${r.address} (${r.path}:${r.line}) ${r.text}`, `    Why: ${r.reason}`]));
  }
  lines.push(`Model: ${report.model} (${report.provider}), ${cost(report)}`, `Run: ${report.runId}`);
  return printable(formatWriteSummary(report.write) + lines.join("\n") + "\n");
}

/** How much of the chosen source was read, and every file that was not, with the reason (NEW-16). None is left out of the list. */
export function coverageLines(coverage: DocumentReport["coverage"]): string[] {
  if (coverage === null) return [];
  const { files, read, unread } = coverage;
  if (unread.length === 0) return [`Read: all ${plural(files, "file")} chosen`];
  return [`Read: ${read} of ${plural(files, "file")} chosen. Not read (${unread.length}):`, ...unread.map((u) => `  ${u.path}: ${u.reason}`)];
}

/** A path as typed, relative to where it was typed, as one relative to the project root. */
function projectPath(projectRoot: string, cwd: string, given: string): string {
  const absolute = resolve(cwd, given);
  const path = relative(projectRoot, absolute);
  if (path.startsWith("..") || isAbsolute(path)) throw new UsageError(`${given} is not inside the project at ${projectRoot}`);
  if (!existsSync(join(projectRoot, path))) throw new UsageError(`there is no ${given}`);
  return path === "" ? "." : path.split(sep).join("/");
}

/** The features the model found and why, before the plan for them is shown. */
export function formatPick(pick: PickReport): string {
  const features = pick.features.flatMap((f) => [`  ${f.name} (${f.paths.join(", ")}): ${f.reason}`, `    ${f.scope}`]);
  const more = pick.omitted.length - MAX_LISTED;
  const omitted = pick.omitted.slice(0, MAX_LISTED).map((o) => `  ${o.key}${o.reason === null ? "" : `: ${o.reason}`}`);
  const lines = [pick.about, `Features (${pick.features.length}, from ${pick.picks.length} of ${plural(pick.picks.length + pick.omitted.length, "folder")}):`, ...features, `Left out: ${pick.leftOut}`, ...omitted, ...(more > 0 ? [`  and ${more} more`] : []), ""];
  return printable(lines.join("\n"));
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, offline: { type: "boolean", default: false }, pick: { type: "boolean", default: false }, "no-audit": { type: "boolean", default: false }, model: { type: "string" }, "max-rules": { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const maxRules = values["max-rules"] === undefined ? undefined : Number(values["max-rules"]);
  if (maxRules !== undefined && (!/^\d+$/.test(values["max-rules"]!) || maxRules < 1 || maxRules > 50)) throw new UsageError("--max-rules must be a whole number from 1 to 50");
  if (values.pick && positionals.length > 0) throw new UsageError("--pick maps all the project's folders into features; leave it out to name folders yourself");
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
    ...(values["no-audit"] ? ["--no-audit"] : []),
    ...(values.model === undefined ? [] : [`--model=${values.model}`]),
    ...(maxRules === undefined ? [] : [`--max-rules=${maxRules}`]),
  ];

  // Ctrl-C stops the run between requests, and the request under way (UI-06).
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  // Once the import is approved and under way, so that the workspace can show it running.
  let listed = values["dry-run"];
  let report: DocumentReport;
  let features: PickReport["features"] | undefined;
  let about: string | undefined;
  try {
    if (values.pick) {
      if (!values["no-audit"] && !values["dry-run"]) {
        // `documentCode` looks as well, but by then the choice of features has been paid for.
        const lock = acquireLock(project, "document");
        try {
          refuseInterrupted(project);
        } finally {
          lock.release();
        }
      }
      const pick = await pickFolders(
        project,
        { readme: true, signal: stop.signal },
        {
          started: (_, notices) => {
            for (const notice of notices) io.stderr(`speckeeper: ${notice}\n`);
          },
          approve: async ({ folders, files, headings, preview }) => {
            const cost = preview.estimatedCostUsd === null ? "cost unknown" : `about $${preview.estimatedCostUsd.toFixed(2)} at list price`;
            const readme = headings.length > 0 ? ` the ${plural(headings.length, "heading")} of the README below,` : "";
            const shown = headings.length > 0 ? `${preview.items.map((i) => `  ${i.path}, ${plural(i.bytes ?? 0, "byte")}${i.redactions > 0 ? `, ${i.redactions} redacted` : ""}:`).join("\n")}\n${headings.map((h) => `    ${h}`).join("\n")}\n` : "";
            if (!(json && values.yes)) io.stderr(printable(`To map the project into features, ${PICK_MODEL} is sent the names of ${plural(folders, "folder")} and their ${plural(files, "file")},${readme} and nothing else that is in them (${cost}).\n${shown}`));
            if (values.yes) return true;
            if (io.ask) return io.ask(headings.length > 0 ? "Send these names and headings to the model?" : "Send these names to the model?");
            io.stderr("Nothing was sent. Pass --yes to send them.\n");
            return false;
          },
        },
      );
      if (pick.outcome !== "picked" || pick.features.length === 0) {
        io.stderr(printable(`speckeeper: no feature was found: ${pick.reason ?? pick.leftOut}\n`));
        return EXIT_FAILED;
      }
      if (!(json && values.yes)) io.stderr(formatPick(pick));
      features = pick.features;
      about = pick.about;
      paths = pathsFor(pick.documents, new Set(pick.picks.map((p) => p.key)));
    }
    report = await documentCode(
      project,
      {
        paths,
        features,
        about,
        audit: !values["no-audit"],
        yes: values.yes,
        dryRun: values["dry-run"],
        offline: values.offline,
        allowDirty: values["allow-dirty"],
        model: values.model,
        maxRules,
        // As recorded, paths are relative to the project, wherever the command was typed. A mapped run says so, because its paths alone would give other documents.
        args: [...(features ? ["--pick"] : []), ...paths, ...flags],
        signal: stop.signal,
      },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          // With --json and --yes nobody is asked, so stderr stays quiet too.
          if (event.type === "plan" && !(json && values.yes)) io.stderr(formatPlan(event.plan, event.preview));
          if (event.type === "step" && /^(?:Writing the (?:product|implementation)|Auditing)/.test(event.step) && !json) io.stderr(`${event.step}\n`);
          if (!listed && event.type === "document" && event.document.state === "running") {
            listed = true;
            const line = trackedLine(track(io, project.projectRoot));
            if (line !== null && !json) io.stderr(printable(`${line}\n`));
          }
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
  usage: "speckeeper document [paths] [--pick] [--yes] [--dry-run] [--offline] [--model <name>] [--max-rules <n>] [--no-audit] [--allow-dirty] [--json]",
  summary: "write observed rules, with evidence, from code and tests; shows what would be sent first",
  run,
};
