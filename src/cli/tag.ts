import { TagKeySchema, TagValueSchema, formatTags, parseAddress, parseRuleReference } from "../documents/index.ts";
import { loadRequirements, tagRules } from "../requirements/index.ts";
import type { DimensionInUse, TagReport } from "../requirements/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { plural, printable } from "./text.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function tagKey(given: string, flag: string): string {
  const parsed = TagKeySchema.safeParse(given);
  if (!parsed.success) throw new UsageError(`${flag} ${given}: ${parsed.error.issues[0]!.message}`);
  return given;
}

/** `feature=combat`, split at the first `=`. */
export function tagPair(given: string, flag = "tag"): [key: string, value: string] {
  const at = given.indexOf("=");
  if (at < 0) throw new UsageError(`${flag} ${given}: write it as <key>=<value>, such as feature=combat`);
  const value = given.slice(at + 1);
  const parsed = TagValueSchema.safeParse(value);
  if (!parsed.success) throw new UsageError(`${flag} ${given}: the value ${parsed.error.issues[0]!.message}`);
  return [tagKey(given.slice(0, at), flag), value];
}

/** Pairs as the actions take them: a key given twice has two values. */
export function tagSet(pairs: readonly (readonly [string, string])[]): Record<string, string[]> {
  const set: Record<string, string[]> = {};
  for (const [key, value] of pairs) set[key] = [...(Object.hasOwn(set, key) ? set[key]! : []), value];
  return set;
}

/** What `speckeeper tag --json` prints without arguments. */
export interface TagListReport {
  readonly command: "tag";
  readonly ok: true;
  readonly dimensions: readonly DimensionInUse[];
}

export function formatDimensions(dimensions: readonly DimensionInUse[]): string {
  if (dimensions.length === 0) return "No tags yet. Add one with: speckeeper tag <rule or document> feature=<name>\n";
  const lines = dimensions.flatMap((d) => [
    `${d.key}${d.description === null ? "" : `: ${d.description}`} (${plural(d.tagged, "rule")} tagged, ${d.untagged} without${d.declared ? "" : "; not declared in project.toml"})`,
    ...d.values.map((v) => `  ${v.value}: ${plural(v.rules, "rule")}${d.restricted && !v.declared ? " (not listed in project.toml)" : ""}`),
  ]);
  return printable(lines.join("\n") + "\n");
}

export function formatTagReport(report: TagReport): string {
  const lines: string[] = [];
  const dry = report.write.outcome === "dry-run";
  if (report.message !== null) lines.push(`Not tagged: ${report.message}`);
  else {
    for (const r of report.results) {
      const tags = Object.keys(r.tags).length === 0 ? "no tags" : formatTags(r.tags);
      if (r.outcome === "refused") lines.push(`Not tagged: ${r.target}: ${r.message}`);
      else lines.push(`${r.target}: ${tags}${r.outcome === "unchanged" ? " (as before)" : dry ? " (dry run)" : ""}`);
    }
  }
  lines.push(...report.notes.map((n) => `Note: ${n}`));
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const many = { type: "string", multiple: true, default: [] as string[] } as const;
  const { values, positionals } = parseFlags({ args: [...args], options: { ...WRITE_FLAGS, remove: many, inherit: many }, allowPositionals: true, strict: true });
  const project = await resolveProject(io.cwd);
  if (positionals.length === 0 && values.remove.length + values.inherit.length === 0) {
    const report: TagListReport = { command: "tag", ok: true, dimensions: (await loadRequirements(project, { check: false })).dimensions };
    io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatDimensions(report.dimensions));
    return EXIT_OK;
  }
  // An address or a document ID never holds "=", so the two cannot be mistaken for each other.
  const targets = positionals.filter((p) => !p.includes("="));
  const pairs = positionals.filter((p) => p.includes("=")).map((p) => tagPair(p));
  const bad = targets.find((t) => parseAddress(t) === null && parseRuleReference(t) === null);
  if (bad !== undefined) throw new UsageError(`"${bad}" is neither a rule or document, such as combat.weapons#LASER-01, LASER-01 alone or combat.weapons, nor a tag such as feature=combat`);
  if (targets.length === 0) throw new UsageError("name the rules or documents to tag, such as combat.weapons#LASER-01 or combat.weapons");
  const remove = values.remove.map((k) => tagKey(k, "--remove"));
  const inherit = values.inherit.map((k) => tagKey(k, "--inherit"));
  if (pairs.length + remove.length + inherit.length === 0) throw new UsageError("say what to change: <key>=<value>, --remove <key> or --inherit <key>");
  const { allowDirty: _, ...options } = writeOptions(io, values);
  const report = await tagRules(
    project,
    { targets, ...(pairs.length > 0 ? { set: tagSet(pairs) } : {}), ...(remove.length > 0 ? { remove } : {}), ...(inherit.length > 0 ? { inherit } : {}) },
    options,
  );
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatTagReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const tagCommand: Command = {
  name: "tag",
  usage: "speckeeper tag [<address or document>... [<key>=<value>]... [--remove <key>]... [--inherit <key>]... [--dry-run] [--yes]] [--json]",
  summary: "tag rules, or a document for all its rules, such as feature=combat; without arguments, list the tags in use",
  run,
};
