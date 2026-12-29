import { parseAddress } from "../documents/index.ts";
import { clearImplementation, markImplemented, statusPhrase } from "../requirements/index.ts";
import type { ImplementReport } from "../requirements/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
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
    options: { ...WRITE_FLAGS, code: many, quote: many, test: many, note: { type: "string" }, clear: { type: "boolean", default: false } },
    allowPositionals: true,
    strict: true,
  });
  const [address, ...rest] = positionals;
  if (address === undefined || rest.length > 0 || !parseAddress(address)?.localId) throw new UsageError("name one rule, such as combat.weapons#LASER-01");
  const { allowDirty: _, ...options } = writeOptions(io, values);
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
  usage: "speckeeper implement <address> [--code <path>:<from>-<to> --quote <text>]... [--test <path>::<name>]... [--note <text>] [--clear] [--dry-run] [--yes] [--json]",
  summary: "cite the code that implements a confirmed rule, and its tests; --clear takes a citation back",
  run,
};
