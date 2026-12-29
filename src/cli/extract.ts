/** EXPERIMENTAL: `speckeeper extract`, the command line of `extractClaims`. */
import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { formatPreview } from "../model/index.ts";
import { EXPERIMENTAL_NOTICE, extractClaims } from "../pipeline/extract.ts";
import type { ExtractPlan, ExtractReport, ExtractedClaim } from "../pipeline/extract.ts";
import type { OutboundPreview } from "../runs/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { commitName, plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

const USAGE = "speckeeper extract <document ID or spec file> [--dry-run] [--yes] [--offline] [--model <name>] [--json]";

/** `extract --help`: what it does, and what a writing version would need. */
export const EXTRACT_HELP = `${EXPERIMENTAL_NOTICE}

Usage: ${USAGE}

Reads the prose of one spec document (every section except Requirements,
Examples and History) and the code it covers, asks the model once for every
checkable claim in the prose, and checks the answer mechanically:

  - each claim's source text must be in the document, word for word; its line,
    byte range and, in a table, its row and cell are recorded;
  - each citation of code must be in the files that were sent, on the lines
    given; a claim with a citation that is not loses its verdict (unverified);
  - each existing rule a claim is said to repeat or conflict with must exist.

The code is the document's \`paths\` when it has them. Otherwise the project is
surveyed as \`speckeeper document\` would, within the same size budget, and
the plan says which files go and which are left out.

  --dry-run   say so in the report; nothing is written either way
  --yes       send without asking
  --offline   show what would be sent and stop
  --model     instead of the model in project.toml
  --json      the report as data

Nothing is written to specs/ or .speckeeper/evidence/. As for a dry run of
\`document\`, the run is recorded under .speckeeper/local/runs/.

Not built: writing. The report lists under "would write" what a writing
version would do, which needs decisions the format does not hold yet:

  - an observed rule per supported claim no rule states yet, appended to the
    document's Requirements, with its citations as evidence (origin "extract");
  - an anchor from each rule to the span it was derived from. The format has
    no place for one: it would be a field in the evidence file (path, line,
    byte range and a digest of the span, so that an edit of the prose shows
    which rules are stale), or an inline mark in the prose;
  - a dispute for a contradicted claim. Today only a rule can be disputed;
    here the disputed thing is a sentence or a table cell, which has no ID.
`;

const price = (usd: number): string => `$${usd.toFixed(4)}`;

function usage(report: ExtractReport): string {
  const u = report.usage;
  if (u === null) return "nothing was sent";
  const cost = u.costUsd !== null ? `${price(u.costUsd)}${u.costBasis === "estimated" ? " (estimate at list price; a subscription is not billed it)" : ""}` : u.costAtLeastUsd === null ? "unknown" : `unknown, at least ${price(u.costAtLeastUsd)}`;
  const n = (v: number | null): string => (v === null ? "unknown" : String(v));
  return `${plural(u.requests, "request")}, cost ${cost}; tokens: ${n(u.inputTokens)} input, ${n(u.outputTokens)} output, ${n(u.cacheReadTokens)} cache read, ${n(u.cacheWriteTokens)} cache write`;
}

/** The document, the code chosen and left out, and the outbound list, before anything is sent. */
export function formatExtractPlan(plan: ExtractPlan, preview: OutboundPreview): string {
  const { document, code } = plan;
  const lines = [
    `Plan: the prose of ${document.id} (${document.path}) against ${plural(code.sent.length, "file")} at ${plan.tracked ? commitName(plan.revision) : "an unknown revision, because this folder is not in a Git repository"}`,
    `  Prose: ${plan.sections.map((s) => `${s.name} (lines ${s.lines[0]}-${s.lines[1]})`).join(", ")}`,
    code.basis === "paths" ? `  Code: the files the document's paths cover (${code.globs.join(", ")})` : "  Code: the document has no paths, so the project was surveyed as `speckeeper document` would",
    ...code.sent.map((f) => `    sent: ${f.path} (${f.bytes} bytes${f.redactions > 0 ? `, ${f.redactions} redacted` : ""})`),
    ...code.leftOut.map((f) => `    left out: ${f.path}: ${f.reason}`),
    `  Existing rules told to the model: ${plan.knownRules}`,
  ];
  const { excluded, ignored, notSource } = code.neverRead;
  if (excluded + ignored + notSource > 0) lines.push(`Never read: ${plural(excluded, "file")} excluded by the project, ${ignored} matched by .gitignore, ${notSource} that are not source (dot files, lock files, bundles)`);
  return printable(lines.join("\n") + "\n" + formatPreview(preview));
}

function where(path: string, c: ExtractedClaim): string {
  const { table } = c.source;
  const at = `${path}:${c.source.line}`;
  if (!c.anchored) return `${at} (as the model gave it)`;
  const cell = table === null ? "" : `, table row ${table.row}${table.rowLabel === "" ? "" : ` "${table.rowLabel}"`}${table.columnIndex === null ? ", whole row" : `, cell ${table.columnIndex}${table.column === null || table.column === "" ? "" : ` "${table.column}"`}`}`;
  return `${at} [${c.source.section}${cell}] bytes ${c.source.bytes![0]}-${c.source.bytes![1]}`;
}

function claimLines(path: string, c: ExtractedClaim): string[] {
  const lines = [`  ${c.index}. ${where(path, c)}`, `     Source: ${c.source.text}`];
  if (c.source.occurrences > 1) lines.push(`     Note: this text is in the prose ${c.source.occurrences} times; the line decided which is meant`);
  if (c.rule !== null) lines.push(`     Rule:   [${c.rule.prefix}] ${c.rule.text}`);
  if (c.ruleProblem !== null && c.checkable) lines.push(`     Rule problem: ${c.ruleProblem}`);
  if (c.downgraded !== null) lines.push(`     Downgraded: ${c.downgraded}`);
  if (c.difference !== null) lines.push(`     Differs: ${c.difference}`);
  for (const s of c.citations) lines.push(`     Code:   ${s.path}:${s.lines[0]}-${s.lines[1]} ${JSON.stringify(s.quote ?? "")}`);
  for (const r of c.rejectedCitations) lines.push(`     Citation rejected: ${r.path}:${r.lines[0]}-${r.lines[1]} ${JSON.stringify(r.quote)}: ${r.reason}`);
  for (const e of c.existing) lines.push(`     ${e.relation === "states" ? "Already stated by" : "Conflicts with"}: ${e.address} {${e.label}} ${e.text}`);
  for (const d of c.droppedExisting) lines.push(`     Rule reference dropped: ${d.address}: ${d.reason}`);
  return lines;
}

const MAX_UNCOVERED = 40;

/** The report: claims grouped by verdict, then totals, coverage, what a writing version would do, and what it cost. */
export function formatExtractReport(report: ExtractReport): string {
  const lines: string[] = [EXPERIMENTAL_NOTICE];
  const { outcome, plan, totals, coverage } = report;
  if (outcome === "offline" || outcome === "declined") lines.push(`Nothing was sent to a model: ${report.reason ?? "it was not approved"}.`);
  if (outcome === "cancelled") lines.push("Stopped on request.");
  if (outcome === "not-analyzed") lines.push(`Not analyzed: ${report.reason}.`);
  if (outcome === "dry-run") lines.push("Dry run: nothing was written.");
  if (outcome === "analyzed") lines.push("Nothing was written: writes are not built in this experiment, so this run did what --dry-run does.");
  if (plan !== null) lines.push(`Document: ${plan.document.id} (${plan.document.path}), ${plan.document.kind}, "${plan.document.title}"`, `Code: ${plan.code.sent.map((f) => f.path).join(", ") || "none"}${plan.code.leftOut.length > 0 ? `; left out: ${plan.code.leftOut.map((f) => f.path).join(", ")}` : ""}`);

  const path = plan?.document.path ?? "";
  const group = (title: string, claims: readonly ExtractedClaim[]): void => {
    if (claims.length === 0) return;
    lines.push("", `${title} (${claims.length}):`, ...claims.flatMap((c) => claimLines(path, c)));
  };
  const counted = report.claims.filter((c) => c.anchored && c.checkable);
  group("Contradicted by the code", counted.filter((c) => c.verdict === "contradicted"));
  group("Not found in the code given", counted.filter((c) => c.verdict === "not-found"));
  group("Unverified: the model's verdict did not survive the citation check", counted.filter((c) => c.verdict === "unverified"));
  group("Supported by the code", counted.filter((c) => c.verdict === "supported"));
  group("Not checkable: intent, purpose or rationale, never a rule", report.claims.filter((c) => c.anchored && !c.checkable));
  group("Not anchored: the quoted text is not in the document, so these count for nothing", report.claims.filter((c) => !c.anchored));

  if (report.claims.length > 0) {
    lines.push(
      "",
      `Totals: ${plural(totals.claims, "claim")}: ${totals.supported} supported, ${totals.contradicted} contradicted, ${totals.notFound} not found, ${totals.unverified} unverified, ${totals.notCheckable} not checkable, ${totals.notAnchored} not anchored`,
      `Existing rules: ${totals.alreadyStated} of the checkable claims are already stated by a rule, ${totals.conflicting} conflict with one`,
    );
  }
  if (coverage !== null) {
    const percent = (a: number, b: number): string => (b === 0 ? "0%" : `${Math.round((100 * a) / b)}%`);
    lines.push(
      `Coverage: ${coverage.anchored} of ${plural(coverage.units, "prose unit")} (sentences, table rows, diagram lines) are anchored by at least one claim (${percent(coverage.anchored, coverage.units)}; ${percent(coverage.anchoredBytes, coverage.bytes)} of the bytes); ${coverage.anchoredCheckable} by a checkable one (${percent(coverage.anchoredCheckable, coverage.units)})`,
    );
    if (coverage.uncovered.length > 0) {
      lines.push(`Prose no claim reaches (${coverage.uncovered.length}):`, ...coverage.uncovered.slice(0, MAX_UNCOVERED).map((u) => `  ${path}:${u.line} [${u.section}] ${u.text}`));
      if (coverage.uncovered.length > MAX_UNCOVERED) lines.push(`  and ${coverage.uncovered.length - MAX_UNCOVERED} more; --json lists them all`);
    }
  }
  if (report.wouldWrite.length > 0) {
    const of = (action: string): number => report.wouldWrite.filter((w) => w.action === action).length;
    const disputes = report.wouldWrite.filter((w) => w.action === "dispute");
    lines.push(
      "",
      "Would write, if writing were built (it is not; see `speckeeper extract --help`):",
      `  ${plural(of("add-rule"), "observed rule")} added to ${plan?.document.id ?? "the document"}, each anchored to its source span and with its citations as evidence`,
      `  ${plural(of("link-rule"), "anchor")} from a source span to a rule that already states it`,
      `  ${plural(disputes.length, "dispute")}: ${disputes.filter((w) => w.what === "prose-against-code").length} where the code contradicts the prose, ${disputes.filter((w) => w.what === "prose-against-rule").length} where a rule does`,
    );
  }
  const list = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push(`${title}:`, ...items.map((i) => `  ${i}`));
  };
  lines.push("");
  list("Not analyzed", report.notAnalyzed.map((n) => `${n.what}: ${n.reason}`));
  list("Errors", report.errors.map((e) => `${e.subject === null ? "" : `${e.subject}: `}${e.message}`));
  lines.push(`Model: ${report.model} (${report.provider}), ${usage(report)}`, `Run: ${report.runId}`);
  return printable(lines.join("\n") + "\n");
}

/** A spec file as typed becomes its path in the project; anything else is taken for a document ID. */
function documentName(projectRoot: string, cwd: string, given: string): string {
  const absolute = resolve(cwd, given);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) return given;
  const path = relative(projectRoot, absolute);
  if (path.startsWith("..") || isAbsolute(path)) throw new UsageError(`${given} is not inside the project at ${projectRoot}`);
  return path.split(sep).join("/");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: {
      json: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      offline: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      model: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  if (values.help) {
    io.stdout(EXTRACT_HELP);
    return EXIT_OK;
  }
  if (positionals.length !== 1) throw new UsageError("name one document: its ID, such as app.product, or its spec file");
  const project = await resolveProject(io.cwd);
  const document = documentName(project.projectRoot, io.cwd, positionals[0]!);
  const json = values.json;
  if (!json) io.stderr(`${EXPERIMENTAL_NOTICE}\n`);

  const flags = [
    ...(values["dry-run"] ? ["--dry-run"] : []),
    ...(values.yes ? ["--yes"] : []),
    ...(values.offline ? ["--offline"] : []),
    ...(values.model === undefined ? [] : [`--model=${values.model}`]),
  ];
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  let report: ExtractReport;
  try {
    report = await extractClaims(
      project,
      { document, dryRun: values["dry-run"], yes: values.yes, offline: values.offline, model: values.model, args: [document, ...flags], signal: stop.signal },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          // With --json and --yes nobody is asked, so stderr stays quiet too.
          if (event.type === "plan" && !(json && values.yes)) io.stderr(formatExtractPlan(event.plan, event.preview));
          if (event.type === "step" && event.step === "Extracting claims" && !json) io.stderr("Asking the model (one request)\n");
        },
        approve: async () => {
          if (io.ask) return io.ask("Send this to the model?");
          io.stderr("Nothing was sent. Pass --yes to send it.\n");
          return false;
        },
      },
    );
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
  io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatExtractReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const extractCommand: Command = {
  name: "extract",
  usage: USAGE,
  summary: "EXPERIMENTAL: derive checkable claims from a document's prose, each anchored to its text and checked against the code; writes nothing",
  run,
};
