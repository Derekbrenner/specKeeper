import { OutsideProjectError, loadContext, parseContextRequest } from "../context/index.ts";
import type { ContextReport, ContextRule } from "../context/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { describeCitation } from "../sessions/index.ts";
import { statusPhrase } from "../requirements/status.ts";
import { formatTags } from "../documents/index.ts";
import { commitName, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

function standing(rule: ContextRule): string {
  switch (rule.standing) {
    case "intent":
      return "confirmed intent";
    case "behavior":
      return `observed behavior at ${commitName(rule.commit)}${rule.handEdited ? ", reworded by hand since" : ""}`;
    case "disputed":
      return rule.dispute?.status === "regression" ? "confirmed intent, a known regression in the code" : "disputed: confirmed intent the code contradicts";
  }
}

export function formatContext(report: ContextReport): string {
  const lines: string[] = [];
  for (const doc of report.documents) {
    lines.push(`${doc.id}: ${doc.title} (${doc.path})`);
    for (const rule of doc.rules) {
      lines.push(`- ${rule.address} [${standing(rule)}] ${rule.text}`);
      for (const example of rule.examples) lines.push(`    Example: ${example}`);
      if (rule.dispute) lines.push(`    The code since ${commitName(rule.dispute.commit)}: ${rule.dispute.after}`);
      for (const s of rule.sources) lines.push(`    Source: ${s.path}:${s.lines[0]}-${s.lines[1]}`);
      for (const t of rule.tests) lines.push(`    Related test, not run: ${t.path} "${t.name}"`);
      for (const c of rule.sessions) lines.push(`    Session: ${describeCitation(c)}`);
      if (Object.keys(rule.tags).length > 0) lines.push(`    Tags: ${formatTags(rule.tags)}`);
      lines.push(`    Status: ${statusPhrase(rule.status)}`);
    }
    lines.push("");
  }
  if (report.documents.length === 0) lines.push("No rules found.");
  lines.push(...report.notes.map((n) => `Note: ${n}`));
  return printable(lines.join("\n").trimEnd() + "\n");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({ args: [...args], options: { json: { type: "boolean", default: false } }, allowPositionals: true, strict: true });
  if (positionals.every((p) => p.trim() === "")) throw new UsageError("name the paths you are working on, or words to search for");
  const project = await resolveProject(io.cwd);
  try {
    const report = await loadContext(project, await parseContextRequest(project, io.cwd, positionals));
    io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatContext(report));
  } catch (e) {
    throw e instanceof OutsideProjectError ? new UsageError(e.message) : e;
  }
  return EXIT_OK;
}

export const contextCommand: Command = {
  name: "context",
  usage: "speckeeper context <paths or query>... [--json]",
  summary: "rules covering these paths or matching this text, for an agent to read",
  run,
};
