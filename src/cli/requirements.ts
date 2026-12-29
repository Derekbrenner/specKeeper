import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { formatTags } from "../documents/index.ts";
import { STATUS_TAGS, coveredPaths, groupRequirements, isKnownStatus, loadRequirements, statusPhrase, tagFilters } from "../requirements/index.ts";
import type { CitedCode, GroupCounts, Requirement, RequirementGroups, RequirementsFilter, RequirementsModel } from "../requirements/index.ts";
import { describeCitation } from "../sessions/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { tagKey, tagPair } from "./tag.ts";
import { plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

/** What `speckeeper requirements --json` prints: the requirements model and the filter that was asked for. */
export interface RequirementsReport extends RequirementsModel {
  readonly command: "requirements";
  readonly ok: true;
  readonly filter: { readonly status: readonly string[]; readonly label: readonly string[]; readonly origin: readonly string[]; readonly document: readonly string[]; readonly path: readonly string[]; readonly text: string | null; /** `key=value` pairs, and dimensions that may be without a value. */ readonly tag?: readonly string[]; readonly untagged?: readonly string[] };
}

/** What `speckeeper requirements --group-by <tag> --json` prints: the same, with counts per value in place of the list. */
export interface RequirementsGroupReport extends Omit<RequirementsReport, "requirements" | "toRemove"> {
  readonly groupedBy: RequirementGroups;
}

const codeAt = (c: CitedCode): string => `${c.path}:${c.lines[0]}-${c.lines[1]}${c.state === "moved" ? `, now at lines ${c.now![0]}-${c.now![1]}` : c.state === "missing" ? ", no longer there" : c.state === "unread" ? ", not read" : ""}`;

function where(r: Requirement): string[] {
  const lines: string[] = [];
  // A changed rule: the wording before, and the code written for it, which is what there is today (PLAN-04).
  if (r.change === "changed" && r.replaces) {
    lines.push(`    Was${r.replaces.address === r.address ? "" : ` ${r.replaces.address}`}: ${r.replaces.text ?? "(the wording before was not recorded)"}`);
    for (const c of r.replaces.code) lines.push(`    Implemented today, for the wording before: ${codeAt(c)}`);
  }
  for (const c of r.code) lines.push(`    Code: ${codeAt(c)}`);
  // A test is named and looked for, never run (REV-05).
  for (const t of r.tests) lines.push(`    Test, not run: ${t.path} "${t.name}"${t.state === "missing" ? ", not found" : ""}`);
  for (const c of r.sessions) lines.push(`    Session: ${describeCitation(c)}`);
  if (r.implemented && r.marked) {
    const who = r.implemented.by === "agent" ? "an agent" : "a person";
    lines.push(`    No code cited: marked implemented by ${who} (${r.implemented.tool}${r.implemented.client === undefined ? "" : `, ${r.implemented.client}`}) on ${r.implemented.time.slice(0, 10)}${r.implemented.note === undefined ? "" : `: ${r.implemented.note}`}`);
  } else if (r.implemented) {
    const who = r.implemented.by === "agent" ? "an agent" : r.implemented.by === "sync" ? "sync" : "a person";
    lines.push(`    Cited by ${who} (${r.implemented.tool}) on ${r.implemented.time.slice(0, 10)}, ${r.implemented.commit === null ? "code then in the working tree" : `code committed at ${r.implemented.commit.slice(0, 12)}`}`);
  }
  if (r.entered?.via === "agent") lines.push(`    Added by an agent (${r.entered.tool}${r.entered.client === undefined ? "" : `, ${r.entered.client}`}) on ${r.entered.time.slice(0, 10)}${r.entered.note === undefined ? "" : `: ${r.entered.note}`}`);
  if (r.entered?.via === "import") lines.push(`    Copied from project ${r.entered.from?.project ?? "unknown"} on ${r.entered.time.slice(0, 10)}, where it was ${r.entered.from?.label ?? "a rule"}`);
  return lines;
}

export function formatRequirements(report: RequirementsReport): string {
  const { counts } = report;
  const known = STATUS_TAGS.map((s) => s.tag as string);
  const tags = [...known.filter((t) => counts.status[t] !== undefined), ...Object.keys(counts.status).filter((t) => !known.includes(t))];
  const lines = [
    `${plural(counts.total, "rule")}${tags.length > 0 ? `: ${tags.map((t) => `${counts.status[t]} ${t}`).join(", ")}` : ""}.`,
    ...(report.matched === counts.total ? [] : [`${report.matched} shown.`]),
  ];
  // What is left to do, told apart: never built, built for other wording, and code whose rule is gone (PLAN-04).
  const fresh = report.requirements.filter((r) => r.change === "new").length;
  const changed = report.requirements.filter((r) => r.change === "changed").length;
  if (changed + report.toRemove.length > 0) lines.push(`Not implemented yet: ${fresh} new, ${changed} changed, ${report.toRemove.length} to remove.`);
  let document = "";
  for (const r of report.requirements) {
    if (r.documentId !== document) {
      document = r.documentId;
      lines.push("", `${r.documentId} (${r.path})`);
    }
    lines.push(`- ${r.address} [${r.label}; ${statusPhrase(r.status, r.marked)}${r.change === null ? "" : `, ${r.change}`}] ${r.text}`);
    for (const example of r.examples) lines.push(`    Example: ${example}`);
    if (Object.keys(r.tags).length > 0) lines.push(`    Tags: ${formatTags(r.tags)}`);
    lines.push(...where(r));
  }
  if (report.requirements.length === 0) lines.push("", "No requirements match.");
  if (report.toRemove.length > 0) {
    lines.push("", "To remove: these rules were removed and the code they cited is still there.");
    for (const r of report.toRemove) {
      lines.push(`- ${r.address} [removed ${r.removed.time.slice(0, 10)}] ${r.text ?? "(the wording was not recorded)"}`);
      if (Object.keys(r.tags).length > 0) lines.push(`    Tags: ${formatTags(r.tags)}`);
      for (const c of r.code) lines.push(`    Code to remove: ${codeAt(c)}`);
      for (const t of r.tests) lines.push(`    Test, not run: ${t.path} "${t.name}"${t.state === "missing" ? ", not found" : ""}`);
      if (r.removed.note !== undefined) lines.push(`    Why: ${r.removed.note}`);
      lines.push(`    If the code stays: speckeeper remove ${r.address} --dismiss`);
    }
  }
  if (report.notes.length > 0) lines.push("", ...report.notes.map((n) => `Note: ${n}`));
  return printable(lines.join("\n") + "\n");
}

/** The planning view as a table: a row per value, a column per status and label. */
export function formatGroups(report: RequirementsGroupReport): string {
  const { dimension, total, multiValued, sumOfGroups, groups } = report.groupedBy;
  const columns = (known: readonly string[], counts: GroupCounts["status"]): string[] => [...known, ...Object.keys(counts).filter((k) => !known.includes(k))];
  const statuses = columns(STATUS_TAGS.map((s) => s.tag), total.status);
  const labels = columns(["confirmed", "observed", "disputed"], total.label);
  const row = (name: string, c: GroupCounts): string[] => [name, String(c.rules), ...statuses.map((s) => String(c.status[s] ?? 0)), ...labels.map((l) => String(c.label[l] ?? 0))];
  const rows = [
    [dimension, "rules", ...statuses, ...labels],
    ...groups.map((g) => row(g.value ?? `(no ${dimension})`, g)),
    row(multiValued > 0 ? "each rule once" : "total", total),
  ];
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  const lines = rows.map((r) => r.map((cell, i) => (i === 0 ? cell.padEnd(widths[0]!) : cell.padStart(widths[i]!))).join("  ").trimEnd());
  if (report.matched !== report.counts.total) lines.unshift(`${report.matched} of ${plural(report.counts.total, "rule")} match.`, "");
  if (multiValued > 0) lines.push("", `${plural(multiValued, "rule")} with several values ${multiValued === 1 ? "is" : "are"} counted under each of them, so the rows add up to ${sumOfGroups}.`);
  if (groups.length === 1) lines.push("", `No rule here has a ${dimension} tag. Add one with: speckeeper tag <rule or document> ${dimension}=<name>`);
  if (report.notes.length > 0) lines.push("", ...report.notes.map((n) => `Note: ${n}`));
  return printable(lines.join("\n") + "\n");
}

/** A path as typed, made relative to the project root. */
function projectPath(root: string, cwd: string, given: string): string {
  const from = (a: string, b: string): string | null => {
    const path = relative(a, b);
    return isAbsolute(path) || path.split(sep)[0] === ".." ? null : path.split(sep).join("/");
  };
  const at = resolve(cwd, given);
  let inside = from(root, at);
  if (inside === null) {
    try {
      inside = from(realpathSync(root), realpathSync(at));
    } catch {
      inside = null;
    }
  }
  if (inside === null) throw new UsageError(`${given} is outside the project ${root}`);
  return inside === "" ? "." : inside;
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const many = { type: "string", multiple: true, default: [] as string[] } as const;
  const { values } = parseFlags({
    args: [...args],
    options: { json: { type: "boolean", default: false }, status: many, label: many, origin: many, document: many, path: many, text: { type: "string" }, tag: many, untagged: many, "group-by": { type: "string" }, "no-check": { type: "boolean", default: false } },
    allowPositionals: false,
    strict: true,
  });
  const unknown = values.status.find((s) => !isKnownStatus(s));
  if (unknown !== undefined) throw new UsageError(`--status ${unknown}: the statuses are ${STATUS_TAGS.map((s) => s.tag).join(", ")}`);
  const badLabel = values.label.find((l) => !["confirmed", "observed", "disputed"].includes(l));
  if (badLabel !== undefined) throw new UsageError(`--label ${badLabel}: the labels are confirmed, observed and disputed`);
  const pairs = values.tag.map((t) => tagPair(t, "--tag"));
  const untagged = values.untagged.map((k) => tagKey(k, "--untagged"));
  const by = values["group-by"] === undefined ? null : tagKey(values["group-by"], "--group-by");
  const project = await resolveProject(io.cwd);
  const paths = values.path.map((p) => projectPath(project.projectRoot, io.cwd, p));
  const filter: RequirementsFilter = { status: values.status, label: values.label, origin: values.origin, document: values.document, paths: await coveredPaths(project, paths), tags: tagFilters(pairs, untagged), text: values.text ?? null };
  const model = await loadRequirements(project, { filter, check: !values["no-check"] });
  const report: RequirementsReport = {
    command: "requirements",
    ok: true,
    filter: { status: values.status, label: values.label, origin: values.origin, document: values.document, path: paths, text: values.text ?? null, tag: values.tag, untagged },
    ...model,
  };
  if (by !== null) {
    const { requirements, toRemove: _, ...rest } = report;
    const grouped: RequirementsGroupReport = { ...rest, groupedBy: groupRequirements(requirements, by, project.tagDimensions) };
    io.stdout(values.json ? JSON.stringify(grouped, null, 2) + "\n" : formatGroups(grouped));
    return EXIT_OK;
  }
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatRequirements(report));
  return EXIT_OK;
}

export const requirementsCommand: Command = {
  name: "requirements",
  usage: "speckeeper requirements [--status unimplemented|implemented|verified|stale]... [--label <label>]... [--origin <origin>]... [--document <id>]... [--path <path>]... [--text <words>] [--tag <key>=<value>]... [--untagged <key>]... [--group-by <key>] [--no-check] [--json]",
  summary: "every rule with its implementation status; --status unimplemented lists what is left to build, --origin agent what agents added, --group-by feature counts them per feature",
  run,
};
