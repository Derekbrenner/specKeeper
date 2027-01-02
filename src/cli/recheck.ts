import { RECHECK_MODEL, dismissCheck, recheckTests } from "../checks/index.ts";
import type { DismissCheckReport, PairRef, RecheckReport, RecheckResultKind } from "../checks/index.ts";
import { parseAddress, parseRuleReference } from "../documents/index.ts";
import { formatPreview } from "../model/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

const TITLES: readonly (readonly [RecheckResultKind, string])[] = [
  ["no-longer", "Waiting for you, the test no longer checks the rule (not run)"],
  ["cannot-tell", "Waiting for you, the model could not tell"],
  ["still-checks", "Test still checks this rule (not run)"],
  ["rejected", "As before, the answer did not hold up"],
  ["not-looked-at", "As before, not looked at"],
];
const named = (p: PairRef): string => `${p.address}: ${p.path} "${p.name}"`;

export function formatRecheckReport(report: RecheckReport): string {
  const lines: string[] = [];
  const quiet = report.neverChecked === 0 ? [] : [`${plural(report.neverChecked, "test was", "tests were")} never checked against ${report.neverChecked === 1 ? "its rule" : "their rules"}. Name rules or documents to compare them.`];
  if (report.outcome === "nothing-to-check") {
    for (const r of report.results) lines.push(`Not looked at: ${named(r)}: ${r.reason}`);
    return printable([...lines, "No test needs a recheck. Nothing was sent to a model.", ...quiet].join("\n") + "\n");
  }
  if (report.outcome === "offline" || report.outcome === "declined" || report.outcome === "paused") lines.push(`Nothing was sent to a model: ${report.reason}.`, "Not compared:", ...report.results.map((r) => `  ${named(r)}`));
  else {
    if (report.outcome === "dry-run") lines.push("Dry run: nothing was written.");
    if (report.outcome === "cancelled") lines.push("Stopped on request. What was written before stays.");
    for (const [kind, title] of TITLES) {
      const items = report.results.filter((r) => r.result === kind);
      if (items.length > 0) lines.push(`${title}:`, ...items.map((r) => `  ${named(r)}\n    ${r.reason}`));
    }
    if (report.outcome === "rechecked" && report.results.some((r) => r.result === "no-longer" || r.result === "cannot-tell")) lines.push("Change the rule or the test, or dismiss a finding: speckeeper recheck <address> --dismiss <reason>");
  }
  lines.push(...quiet, ...report.taken.map((t) => `Note: ${t}.`));
  for (const e of report.errors) lines.push(`Error: ${e.subject === null ? "" : `${e.subject}: `}${e.message}`);
  for (const file of report.filesWritten) lines.push(`Wrote: ${file}`);
  const { usage } = report;
  const cost = usage === null ? "nothing was sent" : `${plural(usage.requests, "request")}, cost ${usage.costUsd === null ? "unknown" : `$${usage.costUsd.toFixed(4)}${usage.costBasis === "estimated" ? " (estimate)" : ""}`}`;
  lines.push(`Model: ${report.model} (${report.provider}), ${cost}`, `Run: ${report.runId}`);
  return printable(lines.join("\n") + "\n");
}

export function formatDismissReport(report: DismissCheckReport): string {
  const dry = report.write.outcome === "dry-run";
  const line = report.dismissed ? `${dry ? "Would dismiss" : "Dismissed"} the finding about ${named(report.pair!)}. It comes back when the rule or the test changes.` : `Not dismissed: ${report.address}: ${report.message}`;
  const note = report.taken === null ? "" : `Note: ${report.taken}.\n`;
  return printable(`${line}\n${note}${formatWriteSummary(report.write)}`);
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { ...WRITE_FLAGS, offline: { type: "boolean", default: false }, model: { type: "string" }, dismiss: { type: "string" }, test: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const { json } = values;
  for (const target of positionals) if (!parseAddress(target) && !parseRuleReference(target)) throw new UsageError(`"${target}" is neither a rule's address, such as combat.weapons#LASER-01 or LASER-01 alone, nor a document ID, such as combat.weapons`);
  if (values.dismiss === undefined && values.test !== undefined) throw new UsageError("--test goes with --dismiss: it says which finding");

  if (values.dismiss !== undefined) {
    const [address, ...rest] = positionals;
    if (address === undefined || rest.length > 0 || !parseRuleReference(address)) throw new UsageError("name the one rule whose finding to dismiss, such as combat.weapons#LASER-01");
    if (values.dismiss.trim() === "") throw new UsageError("--dismiss takes the reason, in words");
    if (values.offline || values.model !== undefined) throw new UsageError("--dismiss asks no model: leave out --offline and --model");
    const at = values.test?.indexOf("::") ?? -1;
    if (values.test !== undefined && (at <= 0 || at + 2 >= values.test.length)) throw new UsageError(`--test ${values.test}: write it as <path>::<test name>`);
    const test = values.test === undefined ? undefined : { path: values.test.slice(0, at), name: values.test.slice(at + 2) };
    const { allowDirty: _, ...options } = writeOptions(io, values);
    const report = await dismissCheck(await resolveProject(io.cwd), { address, test, reason: values.dismiss }, options);
    io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatDismissReport(report));
    return report.ok ? EXIT_OK : EXIT_FAILED;
  }

  const project = await resolveProject(io.cwd);
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  process.once("SIGINT", interrupt);
  let report: RecheckReport;
  try {
    report = await recheckTests(
      project,
      { targets: positionals, yes: values.yes, dryRun: values["dry-run"], offline: values.offline, model: values.model, args: [...args], signal: stop.signal, env: io.env },
      {
        progress: (event) => {
          if (event.type === "started") for (const notice of event.notices) io.stderr(`speckeeper: ${notice}\n`);
          if (event.type === "plan" && !(json && values.yes)) io.stderr(printable(`Plan: ${plural(event.plan.pairs.length, "test")} in ${plural(event.plan.requests, "request")}, read and not run\n${event.plan.pairs.map((p) => `  ${named(p)}\n`).join("")}`) + formatPreview(event.preview));
        },
        approve: async () => {
          if (io.ask) return io.ask("Send this to the model?");
          io.stderr("Nothing was sent. Pass --yes to send it.\n");
          return false;
        },
        confirmWrite: writeOptions(io, values).confirm!,
      },
    );
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
  io.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatRecheckReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const recheckCommand: Command = {
  name: "recheck",
  usage:
    "speckeeper recheck [<address or document>]... [--yes] [--dry-run] [--offline] [--model <name>] [--allow-dirty] [--json]\n" +
    "  speckeeper recheck <address> --dismiss <reason> [--test <path>::<name>] [--dry-run] [--yes] [--json]",
  summary: `compare rules with the tests cited for them, by reading and without running any: those that changed since the last time, or every test of the rules named; asks ${RECHECK_MODEL} unless --model names another`,
  run,
};
