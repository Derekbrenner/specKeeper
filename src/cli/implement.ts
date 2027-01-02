import { parseAddress, parseRuleReference } from "../documents/index.ts";
import { formatSlices } from "../plans/index.ts";
import { STATUS_TAGS, clearImplementation, formatRepairs, isKnownStatus, markImplemented, markUncited, statusFilter, statusPhrase, tagFilters } from "../requirements/index.ts";
import type { ImplementReport, MarkUncitedReport } from "../requirements/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { tagKey, tagPair } from "./tag.ts";
import { plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatImplementReport(report: ImplementReport): string {
  const lines: string[] = [];
  const dry = report.write.outcome === "dry-run";
  if (report.outcome === "refused") {
    lines.push(`Not recorded: ${report.address}: ${report.problems.length > 0 ? "a reference does not hold" : report.message}`);
    for (const p of report.problems) lines.push(`  ${p.reference}: ${p.reason}`);
  } else if (report.outcome === "cleared") lines.push(`${dry ? "Would clear" : "Cleared"} the citations of ${report.address}: it is not implemented.`);
  else {
    lines.push(`${report.address}: ${statusPhrase(report.status!)}${report.outcome === "unchanged" ? " (already recorded)" : dry ? " (dry run)" : ""}.`);
    for (const c of report.code) lines.push(`  Code: ${c.path}:${c.lines[0]}-${c.lines[1]}`);
    for (const t of report.tests) lines.push(`  Test, not run: ${t.path} "${t.name}"`);
    if (report.codeState) lines.push(report.codeState.committed ? `  The cited code is committed at ${report.codeState.commit!.slice(0, 12)}.` : "  The cited code is in the working tree, not committed.");
  }
  if (report.taken !== null) lines.push(`Note: ${report.taken}.`);
  lines.push(...formatRepairs(report, dry), ...formatSlices(report));
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

export function formatMarkReport(report: MarkUncitedReport): string {
  const lines: string[] = [];
  const dry = report.write.outcome === "dry-run";
  if (report.outcome === "refused") lines.push(`Nothing was marked: ${report.message}`);
  else {
    const what = report.outcome === "marked" ? "implemented, no code cited" : "not implemented";
    lines.push(`${dry ? "Would mark" : "Marked"} ${plural(report.changed.length, "rule")} ${what}:`, ...report.changed.map((a) => `  ${a}`));
  }
  if (report.skipped.length > 0 && !(report.outcome === "refused" && report.skipped.length === 1)) lines.push(`Left as ${report.skipped.length === 1 ? "it is" : "they are"}:`, ...report.skipped.map((s) => `  ${s.address}: ${s.reason}`));
  lines.push(...report.taken.map((t) => `Note: ${t}.`));
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

/** `src/a.ts:14-17`, or `src/a.ts:14` for one line. */
function codeAt(given: string): { path: string; lines: [number, number] } {
  const match = /^(.+):(\d+)(?:-(\d+))?$/.exec(given);
  if (!match) throw new UsageError(`--code ${given}: write it as <path>:<first line>-<last line>, such as src/combat/weapons.ts:14-17`);
  const from = Number(match[2]);
  return { path: match[1]!, lines: [from, match[3] === undefined ? from : Number(match[3])] };
}

function testAt(given: string): { path: string; name: string } {
  const at = given.indexOf("::");
  if (at <= 0 || at + 2 >= given.length) throw new UsageError(`--test ${given}: write it as <path>::<test name>, such as src/combat/weapons.test.ts::laser damages on the firing tick`);
  return { path: given.slice(0, at), name: given.slice(at + 2) };
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const many = { type: "string", multiple: true, default: [] as string[] } as const;
  const { values, positionals } = parseFlags({
    args: [...args],
    options: {
      ...WRITE_FLAGS, code: many, quote: many, test: many, note: { type: "string" }, clear: { type: "boolean", default: false },
      mark: { type: "boolean", default: false }, unmark: { type: "boolean", default: false }, all: { type: "boolean", default: false },
      status: many, label: many, origin: many, tag: many, untagged: many, text: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const { allowDirty: _, ...options } = writeOptions(io, values);
  const filtering = values.status.length + values.label.length + values.origin.length + values.tag.length + values.untagged.length > 0 || values.text !== undefined || values.all;
  if (values.mark || values.unmark) {
    // Without a citation: one rule, whole documents, or everything a filter keeps (MARK-01).
    if (values.mark && values.unmark) throw new UsageError("give --mark or --unmark, not both");
    if (values.clear || values.code.length + values.quote.length + values.test.length > 0) throw new UsageError("--mark and --unmark cite nothing: they take no --code, --quote, --test or --clear");
    for (const target of positionals) if (!parseAddress(target) && !parseRuleReference(target)) throw new UsageError(`"${target}" is neither a rule's address, such as combat.weapons#LASER-01 or LASER-01 alone, nor a document ID, such as combat.weapons`);
    if (positionals.length === 0 && !filtering) throw new UsageError("name rules or documents, give a filter such as --tag feature=combat, or say --all");
    const status = values.status.map(statusFilter);
    const unknown = status.find((s) => !isKnownStatus(s));
    if (unknown !== undefined) throw new UsageError(`--status ${unknown}: the statuses are ${STATUS_TAGS.map((s) => s.tag).join(", ")}`);
    const filter = { status, label: values.label, origin: values.origin, tags: tagFilters(values.tag.map((t) => tagPair(t, "--tag")), values.untagged.map((k) => tagKey(k, "--untagged"))), text: values.text ?? null };
    const marked = await markUncited(
      await resolveProject(io.cwd),
      { implemented: values.mark, ...(positionals.length > 0 ? { targets: positionals } : { all: true }), ...(values.note === undefined ? {} : { note: values.note }) },
      filter,
      options,
    );
    io.stdout(values.json ? JSON.stringify(marked, null, 2) + "\n" : formatMarkReport(marked));
    return marked.ok ? EXIT_OK : EXIT_FAILED;
  }
  if (filtering) throw new UsageError("--status, --label, --origin, --tag, --untagged, --text and --all go with --mark or --unmark");
  const [address, ...rest] = positionals;
  if (address === undefined || rest.length > 0 || !parseRuleReference(address)) throw new UsageError("name one rule, such as combat.weapons#LASER-01, or LASER-01 alone when one rule in force has that ID");
  const project = await resolveProject(io.cwd);
  const note = values.note === undefined ? {} : { note: values.note };
  let report: ImplementReport;
  if (values.clear) {
    if (values.code.length + values.quote.length + values.test.length > 0) throw new UsageError("--clear takes no --code, --quote or --test");
    report = await clearImplementation(project, { address, ...note }, options);
  } else {
    if (values.code.length !== values.quote.length) throw new UsageError("give one --quote for each --code, in the same order: the text inside those lines that shows the behavior");
    if (values.code.length === 0 && values.test.length === 0) throw new UsageError("cite the code with --code <path>:<from>-<to> --quote <text>, name a test with --test <path>::<name>, or both");
    const code = values.code.map((c, i) => ({ ...codeAt(c), quote: values.quote[i]! }));
    report = await markImplemented(project, { address, ...(code.length > 0 ? { code } : {}), ...(values.test.length > 0 ? { tests: values.test.map(testAt) } : {}), ...note }, options);
  }
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatImplementReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const implementCommand: Command = {
  name: "implement",
  usage:
    "speckeeper implement <address> [--code <path>:<from>-<to> --quote <text>]... [--test <path>::<name>]... [--note <text>] [--clear] [--dry-run] [--yes] [--json]\n" +
    "  speckeeper implement [<address or document>]... --mark | --unmark [--all] [--status <status>]... [--label <label>]... [--origin <origin>]... [--tag <key>=<value>]... [--untagged <key>]... [--text <words>] [--note <text>] [--dry-run] [--yes] [--json]",
  summary: "cite the code that implements a confirmed rule, and its tests; --clear takes a citation back; --mark marks rules, documents or everything a filter keeps implemented without a citation, and --unmark takes that back",
  run,
};
