import { DESCRIBE_MODEL, describeProject } from "../describe/index.ts";
import type { DescribeReport } from "../describe/index.ts";
import { EXIT_FAILED, EXIT_OK } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { track, trackedLine } from "./project.ts";
import { printable } from "./text.ts";
import { parseFlags } from "./write.ts";

export function formatDescribeReport(report: DescribeReport): string {
  const lines: string[] = [];
  if (report.outcome === "dry-run") lines.push(report.statement, "It would be started as:", `  ${report.invocation.map((a) => (/^[\w./=:@,+-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`)).join(" ")}`, "with the playbook (`speckeeper guide`) as its task on standard input.", "");
  if (report.account !== null) lines.push("The agent's account:", "", report.account.trim(), "");
  if (report.documents.length > 0 && report.outcome !== "dry-run") lines.push("Documents now:", ...report.documents.map((d) => `  ${d.id} (${d.kind}, ${d.rules} rule${d.rules === 1 ? "" : "s"})  ${d.path}`), `Decisions: ${report.decisions}. Open questions: ${report.openQuestions}.`);
  if (report.advice.length > 0 && report.outcome !== "dry-run") lines.push("Still advised by the playbook:", ...report.advice.map((a) => `  ${a}`));
  if (report.refused.length > 0) lines.push("Refused to the agent:", ...report.refused.map((r) => `  ${r}`));
  if (report.runId !== null) {
    const calls = Object.entries(report.toolCalls).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${n}`).join(", ");
    const cost = report.usage?.costUsd === undefined || report.usage.costUsd === null ? "cost not reported" : `$${report.usage.costUsd.toFixed(2)} at list price as Claude Code reports it; on your plan, not billed`;
    lines.push(`Turns: ${report.turns ?? "unknown"}. Tool calls: ${calls || "none"}.`, `Usage: ${cost}.`, `Run: ${report.runId}`);
  }
  if (report.message !== null) lines.push(report.message);
  return printable(lines.join("\n") + "\n");
}

/**
 * `speckeeper describe`: has a headless Claude Code agent document the
 * project by following the playbook. See `src/describe/index.ts` for what
 * the agent can and cannot do.
 */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { model: { type: "string" }, focus: { type: "string" }, yes: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false }, json: { type: "boolean", default: false } },
    allowPositionals: false,
    strict: true,
  });
  const ask = io.ask;
  const stop = new AbortController();
  const onSignal = (): void => stop.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    const report = await describeProject(io.cwd, {
      model: values.model,
      focus: values.focus,
      dryRun: values["dry-run"],
      yes: values.yes,
      signal: stop.signal,
      ...(io.env === undefined ? {} : { env: io.env }),
      started: (projectRoot: string) => {
        const line = trackedLine(track(io, projectRoot));
        if (line !== null && !values.json) io.stderr(printable(`${line}\n`));
      },
      // With --yes nobody is asked, and what the agent can read is still said before it starts (PRV-09). On standard error, so that --json stays JSON.
      announce: (statement: string) => io.stderr(statement),
      ...(ask === undefined ? {} : { approve: async (statement: string) => (io.stderr(statement), ask("Start the agent?")) }),
      ...(values.json ? {} : { progress: (line: string) => io.stderr(`  ${printable(line)}\n`) }),
    });
    io.stdout(values.json ? JSON.stringify({ command: "describe", ...report }, null, 2) + "\n" : formatDescribeReport(report));
    return report.ok ? EXIT_OK : EXIT_FAILED;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

export const describeCommand: Command = {
  name: "describe",
  usage: "speckeeper describe [--model <name>] [--focus <text>] [--yes] [--dry-run] [--json]",
  summary: `have Claude Code document this project by itself, following the playbook (\`speckeeper guide\`); it reads the project's files and writes only the specification. Model: --model, else [model] in project.toml, else ${DESCRIBE_MODEL}`,
  run,
};
