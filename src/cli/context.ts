import { DOMAIN_DETAILS, OutsideProjectError, loadContext, parseContextRequest } from "../context/index.ts";
import type { ContextDomain, ContextReport, ContextRule, DomainDetail } from "../context/index.ts";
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

function ruleLines(rule: ContextRule): string[] {
  const lines = [`- ${rule.address} [${standing(rule)}] ${rule.text}`];
  for (const example of rule.examples) lines.push(`    Example: ${example}`);
  if (rule.dispute) lines.push(`    The code since ${commitName(rule.dispute.commit)}: ${rule.dispute.after}`);
  for (const s of rule.sources) lines.push(`    Source: ${s.path}:${s.lines[0]}-${s.lines[1]}`);
  for (const t of rule.tests) lines.push(`    Related test, not run: ${t.path} "${t.name}"`);
  for (const c of rule.sessions) lines.push(`    Session: ${describeCitation(c)}`);
  if (Object.keys(rule.tags).length > 0) lines.push(`    Tags: ${formatTags(rule.tags)}`);
  lines.push(`    Status: ${statusPhrase(rule.status)}`);
  return lines;
}

/** The touched part of the domain model, which stands ahead of the rules (ONT-01). Lean unless `--detail` asked for more (ONT-05). */
function domainLines(domain: ContextDomain): string[] {
  const lines = [`Domain model: ${domain.document} (${domain.path})`];
  const named = (name: string, slug: string): string => (name === slug ? slug : `${name} (${slug})`);
  const axes = (record: Readonly<Record<string, readonly string[]>>): string => Object.entries(record).map(([axis, values]) => (values.length > 0 ? `${axis} = ${values.join(" | ")}` : axis)).join("; ");
  const source = (s: { path: string; lines: readonly [number, number] }): string => `    Source: ${s.path}:${s.lines[0]}-${s.lines[1]}`;
  for (const c of domain.concepts) {
    lines.push(`- Concept ${named(c.name, c.slug)}, ${c.kind}`);
    if (c.aliases) lines.push(`    Also called: ${c.aliases.join(", ")}`);
    if (c.state) lines.push(`    Stored state: ${axes(c.state)}`);
    if (c.derived) lines.push(`    Derived: ${axes(c.derived)}`);
    for (const [name, r] of Object.entries(c.relations ?? {})) lines.push(`    Relation: ${name} -> ${r.to} (${r.cardinality ?? "one"})`);
    if (c.invariants) lines.push(`    Invariants: ${c.invariants.join(", ")}`);
    if (c.mentions) lines.push(`    Named by: ${c.mentions.join(", ")}`);
    lines.push(...(c.sources ?? []).map(source));
  }
  for (const a of domain.actors) {
    lines.push(`- Actor ${named(a.name, a.slug)}`);
    if (a.aliases) lines.push(`    Also called: ${a.aliases.join(", ")}`);
    if (a.mentions) lines.push(`    Named by: ${a.mentions.join(", ")}`);
  }
  for (const t of domain.transitions) {
    const move = t.axis === undefined ? "" : `.${t.axis}${t.from || t.to !== undefined ? ` ${t.from?.join(" | ") ?? "(new)"} -> ${t.to ?? "(any)"}` : ""}`;
    lines.push(`- Transition ${t.slug}: ${t.concept}${move}`);
    if (t.actors) lines.push(`    Actors: ${t.actors.join(", ")}`);
    if (t.touches) lines.push(`    Touches: ${t.touches.join(", ")}`);
    if (t.rules) lines.push(`    Rules: ${t.rules.join(", ")}`);
    if (t.check !== undefined) lines.push(`    Check: ${t.check}`);
    lines.push(...(t.sources ?? []).map(source));
  }
  if (domain.invariants && domain.invariants.length > 0) {
    lines.push("", "Rules the model points to, in the documents that own them:");
    for (const pointed of domain.invariants) {
      lines.push(...(pointed.rule ? ruleLines(pointed.rule) : [`- ${pointed.address}: given below, with the rules of its document`]));
      lines.push(`    Referenced by: ${pointed.referencedBy.join(", ")} (${pointed.path})`);
    }
  }
  return lines;
}

export function formatContext(report: ContextReport): string {
  const lines: string[] = [];
  if (report.domain) lines.push(...domainLines(report.domain), "");
  for (const doc of report.documents) {
    lines.push(`${doc.id}: ${doc.title} (${doc.path})`);
    for (const rule of doc.rules) lines.push(...ruleLines(rule));
    lines.push("");
  }
  if (report.documents.length === 0) lines.push("No rules found.");
  lines.push(...report.notes.map((n) => `Note: ${n}`));
  return printable(lines.join("\n").trimEnd() + "\n");
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({ args: [...args], options: { json: { type: "boolean", default: false }, detail: { type: "string", multiple: true } }, allowPositionals: true, strict: true });
  if (positionals.every((p) => p.trim() === "")) throw new UsageError("name the paths you are working on, or words to search for");
  const detail = [...new Set((values.detail ?? []).flatMap((d) => d.split(",")).map((d) => d.trim()).filter((d) => d !== ""))];
  const unknown = detail.filter((d) => !(DOMAIN_DETAILS as readonly string[]).includes(d));
  if (unknown.length > 0) throw new UsageError(`--detail takes ${DOMAIN_DETAILS.join(", ")}; not ${unknown.join(", ")}`);
  const project = await resolveProject(io.cwd);
  try {
    const request = await parseContextRequest(project, io.cwd, positionals);
    const report = await loadContext(project, detail.length > 0 ? { ...request, detail: detail as DomainDetail[] } : request);
    io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatContext(report));
  } catch (e) {
    throw e instanceof OutsideProjectError ? new UsageError(e.message) : e;
  }
  return EXIT_OK;
}

export const contextCommand: Command = {
  name: "context",
  usage: "speckeeper context <paths or query>... [--detail code,rules,mentions] [--json]",
  summary: "rules covering these paths or matching this text, for an agent to read; --detail adds to the domain model's entries the code they cite, the rules they point to or the rules that name them",
  run,
};
