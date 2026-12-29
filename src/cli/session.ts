import { isAbsolute, relative, resolve, sep } from "node:path";
import { formatPreview } from "../model/index.ts";
import { importSession } from "../pipeline/index.ts";
import type { SessionPlan, SessionReport } from "../pipeline/index.ts";
import type { OutboundPreview } from "../runs/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { commitName, plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags } from "./write.ts";

const matchLines = (match: SessionPlan["match"]): string[] => match.commits.flatMap((c) => [`Matched ${commitName(c.id)}: ${c.subject}`, ...c.basis.map((b) => `    ${b}`)]);
const importLine = (i: NonNullable<SessionReport["import"]>): string =>
  `Session ${i.session}: ${plural(i.events, "event")} (${i.byActor.user} user, ${i.byActor.assistant} assistant, ${i.byActor.tool} tool), ${i.added} new, ${plural(i.redactions, "secret")} redacted`;

/** The match, its basis and every event that would go, before anything is sent (CAP-02, PRV-02). */
export function formatSessionPlan(plan: SessionPlan, preview: OutboundPreview): string {
  const lines = [importLine(plan.import), ...matchLines(plan.match), `${plural(plan.rules.length, "rule")} to ask about${plan.rules.length === 0 ? "" : `: ${plan.rules.join(", ")}`}`];
  if (plan.import.stored !== null) lines.push(`The redacted text is in ${plan.import.stored}`);
  const left = [...(plan.toolEventsLeftOut > 0 ? [plural(plan.toolEventsLeftOut, "tool event")] : []), ...(plan.assistantEventsLeftOut > 0 ? [plural(plan.assistantEventsLeftOut, "assistant event")] : [])];
  if (left.length > 0) lines.push(`Not sent: ${left.join(", ")}`);
  return printable(lines.join("\n") + "\n" + (preview.items.length > 0 ? formatPreview(preview) : ""));
}

function cost({ usage }: SessionReport): string {
  if (usage === null) return "nothing was sent";
  const price = usage.costUsd !== null ? `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}` : usage.costAtLeastUsd === null ? "unknown" : `unknown, at least $${usage.costAtLeastUsd.toFixed(4)}`;
  return `${plural(usage.requests, "request")}, cost ${price}`;
}

const MAX_LISTED = 20;

export function formatSessionReport(report: SessionReport): string {
  const lines: string[] = [];
  const list = (title: string, items: readonly string[]): void => {
    if (items.length === 0) return;
    lines.push(`${title}:`, ...items.slice(0, MAX_LISTED).map((i) => `  ${i}`));
    if (items.length > MAX_LISTED) lines.push(`  and ${items.length - MAX_LISTED} more; --json lists them all`);
  };
  const { outcome } = report;
  if (outcome === "invalid-export") {
    lines.push(`Not imported: ${report.reason}.`, ...report.diagnostics.slice(0, MAX_LISTED).map((d) => `${d.path}:${d.line}: ${d.message}`));
    if (report.diagnostics.length > MAX_LISTED) lines.push(`and ${report.diagnostics.length - MAX_LISTED} more problems`);
    return printable(lines.join("\n") + "\n");
  }
  if (report.import !== null) lines.push(importLine(report.import));
  if (outcome === "no-match") {
    lines.push(`No matching commit: ${report.reason}.`, "Nothing was imported or written. Name the commit with --commit <commit> to attach the session to it.");
    return printable(lines.join("\n") + "\n");
  }
  if (report.match !== null) lines.push(...matchLines(report.match));
  if (outcome === "offline" || outcome === "declined") lines.push(`Nothing was sent to a model: ${report.reason ?? "it was not approved"}.`);
  else if (outcome === "cancelled") lines.push("Stopped on request.");
  else if (outcome === "not-analyzed") lines.push(`Not analyzed: ${report.reason}.`);
  else if (outcome === "dry-run") lines.push("Dry run: nothing was written.");
  else if (outcome === "unchanged" && report.usage === null) lines.push(`Nothing to ask: ${report.reason}.`);
  const where = (u: { event: string; bytes: readonly [number, number]; quote: string }): string => `event ${u.event} bytes ${u.bytes[0]}-${u.bytes[1]}, "${u.quote.replace(/\s+/g, " ")}"`;
  list("Confirmed by the user's words", report.confirmed.map((u) => `${u.address}: ${where(u)}`));
  list("Proposed for Rationale, to add by hand if it is right", report.rationale.flatMap((u) => [`${u.address}: ${u.line}`, `    from ${where(u)}`]));
  list("Attached to an open dispute", report.context.map((u) => `${u.address}: ${where(u)}`));
  list("Taken back later in the session", report.cancelled.map((u) => `${u.address} (${u.kind}): ${where(u)}: ${u.reason}`));
  list("Changes nothing", report.ignored.map((u) => `${u.address} (${u.kind}): ${where(u)}: ${u.reason}`));
  list("Not analyzed", report.notAnalyzed.map((n) => `${n.what}: ${n.reason}`));
  list("Errors", report.errors.map((e) => `${e.subject === null ? "" : `${e.subject}: `}${e.message}`));
  if (report.import !== null && report.import.ignoredFields.length > 0) lines.push(`Fields of the export left out: ${report.import.ignoredFields.join(", ")}`);
  lines.push(`Model: ${report.model} (${report.provider}), ${cost(report)}`, `Run: ${report.runId}`);
  return printable(formatWriteSummary(report.write) + lines.join("\n") + "\n");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, commit: { type: "string" }, offline: { type: "boolean", default: false }, model: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const [given, ...rest] = positionals;
  if (given === undefined || rest.length > 0) throw new UsageError("name one session export");
  if (values.commit !== undefined && (values.commit === "" || values.commit.startsWith("-"))) throw new UsageError("--commit takes a commit, such as a branch, a tag or a commit ID");
  const project = await resolveProject(io.cwd);
  const file = resolve(io.cwd, given);
  // As recorded, a path in the project is relative to it. One outside keeps its name only.
  const inside = relative(project.projectRoot, file).split(sep).join("/");
  const recorded = inside.startsWith("../") || isAbsolute(inside) ? file : inside;
  const json = values.json;
  const flags = [
    ...(values.commit === undefined ? [] : [`--commit=${values.commit}`]),
    ...(values.yes ? ["--yes"] : []),
    ...(values["dry-run"] ? ["--dry-run"] : []),
    ...(values.offline ? ["--offline"] : []),
    ...(values["allow-dirty"] ? ["--allow-dirty"] : []),
    ...(values.model === undefined ? [] : [`--model=${values.model}`]),
  ];

  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  let report: SessionReport;
  try {
    report = await importSession(
      project,
      file,
      { commit: values.commit, yes: values.yes, dryRun: values["dry-run"], offline: values.offline, allowDirty: values["allow-dirty"], model: values.model, args: [recorded, ...flags], signal: stop.signal },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          // With --json and --yes nobody is asked, so stderr stays quiet too.
          if (event.type === "plan" && !(json && values.yes)) io.stderr(formatSessionPlan(event.plan, event.preview));
        },
        approve: async () => {
          if (io.ask) return io.ask("Send this session text to the model?");
          io.stderr("Nothing was sent. Pass --yes to send this session text.\n");
          return false;
        },
      },
    );
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
  io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatSessionReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const sessionCommand: Command = {
  name: "session",
  usage: "speckeeper session <export> [--commit <commit>] [--yes] [--dry-run] [--offline] [--model <name>] [--allow-dirty] [--json]",
  summary: "attach a coding session to the commits it led to: confirms observed rules the user stated outright and proposes rationale",
  run,
};
