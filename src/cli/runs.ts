import { loadSpecSet, parseAddress, parseRuleReference, resolveRule } from "../documents/index.ts";
import { RUN_ID_PATTERN, RUN_OUTCOMES, RUN_TRIGGERS, getRun, listRuns } from "../runs/index.ts";
import type { RunCounts, RunDetail, RunOutcome, RunPage, RunSummary, RunTrigger, RunUsage } from "../runs/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { commitName, plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

export const DEFAULT_RUN_LIMIT = 20;

type Listed = RunSummary | RunDetail;

/** `2026-01-02 03:04:05` in UTC, as the record has it. */
const time = (iso: string): string => `${iso.slice(0, 19).replace("T", " ")}Z`;

function duration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

function cost(usage: RunUsage | null): string {
  if (usage === null) return "none, no model was called";
  if (usage.costUsd !== null) return `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}`;
  return usage.costAtLeastUsd === null ? "unknown" : `unknown, at least $${usage.costAtLeastUsd.toFixed(4)}`;
}

/** `3 rules added, 1 dispute raised`; the counts that are not zero. */
function changes(c: RunCounts): string {
  const parts: [number, string][] = [
    [c.rulesAdded, `${plural(c.rulesAdded, "rule")} added`],
    [c.rulesRewritten, `${plural(c.rulesRewritten, "rule")} rewritten`],
    [c.rulesRetired, `${plural(c.rulesRetired, "rule")} retired`],
    [c.rulesSuperseded, `${plural(c.rulesSuperseded, "rule")} superseded`],
    [c.rulesConfirmed, `${plural(c.rulesConfirmed, "rule")} confirmed`],
    [c.rulesRemoved, `${plural(c.rulesRemoved, "rule")} rejected`],
    [c.idsAllocated, `${plural(c.idsAllocated, "ID")} allocated`],
    [c.disputesRaised, `${plural(c.disputesRaised, "dispute")} raised`],
    [c.evidenceRejected, `${plural(c.evidenceRejected, "evidence rejection")}`],
    [c.evidenceRepaired, `${plural(c.evidenceRepaired, "evidence repair")}`],
    [c.filesWritten, `${plural(c.filesWritten, "file")} written`],
    [c.filesSkipped, `${plural(c.filesSkipped, "file")} skipped`],
    [c.errors, plural(c.errors, "error")],
  ];
  return parts.flatMap(([n, text]) => (n > 0 ? [text] : [])).join(", ") || "nothing written";
}

const outcome = (run: Listed): string => `${run.outcome}${run.outcomeReason === null ? "" : `: ${run.outcomeReason}`}`;
const asked = (run: Listed): string => [run.command, ...run.args.map((a) => (/\s/.test(a) || a === "" ? JSON.stringify(a) : a))].join(" ");

function progress(run: Listed): string | null {
  if (run.progress === null) return null;
  const { step, detail, done, total } = run.progress;
  return `${step}${detail === null ? "" : `, ${detail}`}${done === null ? "" : ` (${done}${total === null ? "" : ` of ${total}`})`}`;
}

export function formatRuns(page: RunPage): string {
  const lines = page.runs.flatMap((run) => [
    `${run.id}  ${time(run.startedAt)}  ${asked(run)}${run.trigger === "automatic" ? " (automatic)" : ""}`,
    `  ${outcome(run)}; ${run.outcome === "running" ? (progress(run) ?? "starting") : changes(run.counts)}`,
  ]);
  if (page.runs.length === 0) lines.push("No runs.");
  if (page.next !== null) lines.push(`Older runs: add --before ${page.next}`);
  for (const u of page.unreadable) lines.push(`Not shown: ${u.id}: ${u.message}`);
  return printable(lines.join("\n") + "\n");
}

export function formatRun(run: RunDetail): string {
  const { usage, write } = run;
  const lines = [
    `Run ${run.id}`,
    `Command: ${asked(run)}`,
    `Trigger: ${run.trigger}`,
    `Outcome: ${outcome(run)}`,
    `Started: ${time(run.startedAt)}`,
    `Duration: ${run.durationMs === null ? "unknown" : duration(run.durationMs)}`,
    `Revision: ${commitName(run.revision)}`,
  ];
  if (run.outcome === "running") lines[5] = `Now: ${progress(run) ?? "starting"}${run.cancelRequestedAt === null ? "" : ", asked to stop"}`;
  if (run.commitRange) lines.push(`Commits: ${run.commitRange.from === null ? "up to" : `${run.commitRange.from.slice(0, 12)} to`} ${run.commitRange.to.slice(0, 12)}`);
  lines.push(`Model: ${run.model === null ? "none" : `${run.model}${run.provider === null ? "" : ` (${run.provider})`}`}`);
  if (usage) {
    const known = (n: number | null): string => (n === null ? "unknown" : String(n));
    lines.push(`Requests: ${usage.requests}`, `Tokens: ${known(usage.inputTokens)} in, ${known(usage.outputTokens)} out`);
  }
  lines.push(`Cost: ${cost(usage)}`, `Changes: ${changes(run.counts)}`);
  const list = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push(`${title}:`, ...items.map((i) => `  ${i}`));
  };
  list("Sent to the model", (run.preview?.items ?? []).map((i) => `${i.path}${i.lines === null ? "" : `:${i.lines[0]}-${i.lines[1]}`}`));
  list("Documents", run.documents.map((d) => `${d.path}: ${d.state}${d.message === null ? "" : `, ${d.message}`}`));
  list("Files written", write.filesWritten);
  list("Files skipped", write.filesSkipped.map((f) => `${f.path}: ${f.message}`));
  list("Rules changed", run.touched.map((t) => `${t.address}: ${t.change}${t.other === null ? "" : ` (${t.other})`}`));
  list("Tags changed", write.rules.tagged ?? []);
  list("Rules left alone", write.rules.skipped.map((s) => `${s.documentId}#${s.ruleId}: ${s.message}`));
  list("Evidence rejected", write.evidenceRejected.map((r) => `${r.rule}: ${r.reason}`));
  list("Evidence repaired", write.evidenceRepaired.map((r) => r.message));
  list("Not analyzed", run.notAnalyzed.map((n) => `${n.what}: ${n.reason}`));
  list("Errors", run.errors.map((e) => `${e.subject === null ? "" : `${e.subject}: `}${e.message}`));
  if (run.diff !== "") lines.push("", run.diff.trimEnd());
  if (run.pendingWrite) {
    const what = run.outcome === "running" ? "Being written now:" : "It stopped while writing this, so some of it may be on disk:";
    lines.push("", what, ...run.pendingWrite.files.map((f) => `  ${f}`), "", run.pendingWrite.diff.trimEnd());
  }
  return printable(lines.join("\n") + "\n");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: {
      json: { type: "boolean", default: false },
      limit: { type: "string" },
      before: { type: "string" },
      command: { type: "string" },
      outcome: { type: "string", multiple: true },
      trigger: { type: "string" },
      document: { type: "string" },
      rule: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const print = (value: object, text: () => string): void => io.stdout(values.json ? JSON.stringify(value, null, 2) + "\n" : text());
  const { json: _, ...filters } = values;
  const [id, ...rest] = positionals;
  if (rest.length > 0) throw new UsageError("name one run");
  if (id !== undefined) {
    if (Object.values(filters).some((v) => v !== undefined)) throw new UsageError("filters apply to the list, not to one run");
    if (!RUN_ID_PATTERN.test(id)) throw new UsageError(`"${id}" is not a run ID; \`speckeeper runs\` lists them`);
    const found = await getRun(await resolveProject(io.cwd), id);
    if (found === null) throw new Error(`no run ${id}`);
    print({ command: "runs", ok: true, run: found }, () => formatRun(found));
    return EXIT_OK;
  }

  const limit = values.limit === undefined ? DEFAULT_RUN_LIMIT : Number(values.limit);
  if (!/^\d+$/.test(values.limit ?? "1") || !Number.isSafeInteger(limit) || limit < 1) throw new UsageError("--limit must be a whole number from 1");
  if (values.before !== undefined && !RUN_ID_PATTERN.test(values.before)) throw new UsageError("--before must be a run ID");
  const outcomes = values.outcome;
  if (outcomes?.some((o) => !(RUN_OUTCOMES as readonly string[]).includes(o))) throw new UsageError(`--outcome must be one of ${RUN_OUTCOMES.join(", ")}`);
  if (values.trigger !== undefined && !(RUN_TRIGGERS as readonly string[]).includes(values.trigger)) throw new UsageError(`--trigger must be one of ${RUN_TRIGGERS.join(", ")}`);
  // An address is looked for as it is given: old runs name rules that are gone. A bare ID stands for the rule in force that has it (ADDR-01).
  if (values.rule !== undefined && !parseRuleReference(values.rule)) throw new UsageError(`"${values.rule}" is not a rule's address; write it as combat.weapons#LASER-01`);
  const project = await resolveProject(io.cwd);
  const bare = values.rule !== undefined && !parseAddress(values.rule)?.localId ? resolveRule(await loadSpecSet(project), values.rule) : null;
  if (bare?.ok === false) throw new Error(bare.message);
  const taken = bare?.taken ?? null;
  const page = await listRuns(project, {
    limit,
    before: values.before,
    command: values.command,
    outcomes: outcomes as RunOutcome[] | undefined,
    trigger: values.trigger as RunTrigger | undefined,
    document: values.document,
    rule: bare?.address ?? values.rule,
  });
  print({ command: "runs", ok: true, ...page, ...(taken === null ? {} : { taken }) }, () => formatRuns(page) + (taken === null ? "" : printable(`Note: ${taken}.\n`)));
  return EXIT_OK;
}

export const runsCommand: Command = {
  name: "runs",
  usage:
    "speckeeper runs [<id>] [--limit <n>] [--before <id>] [--command <name>] [--outcome <outcome>]... [--trigger manual|automatic] [--document <id or path>] [--rule <address>] [--json]",
  summary: "what each run changed, newest first; with an ID, one run and its diff",
  run,
};
