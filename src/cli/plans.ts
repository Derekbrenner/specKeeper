import { PLANS_DIR, loadPlan, loadPlans } from "../plans/index.ts";
import type { PlanList, PlanProgress, PlanReport, PlanRule, PlanSummary } from "../plans/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { indented, plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

export function progressText(p: PlanProgress): string {
  if (p.total === 0) return "no rules named";
  const more = [...(p.stale > 0 ? [`${p.stale} stale`] : []), ...(p.missing > 0 ? [`${p.missing} no longer in force or not found`] : [])];
  return `${p.implemented} of ${plural(p.total, "rule")} implemented${more.length > 0 ? `, ${more.join(", ")}` : ""}`;
}

const facts = (p: PlanSummary): string =>
  `${p.status ?? "no status"}${p.finished === null ? "" : ` on ${p.finished}`}; ${p.written === null ? "no date" : `written ${p.written}`}; ${progressText(p.progress)}`;

export function formatPlans({ plans, notes }: PlanList): string {
  const lines = plans.length === 0 ? [`No plans. A plan is a Markdown file in ${PLANS_DIR}/ at the project root, such as ${PLANS_DIR}/2026-01-31-search.md.`] : [];
  for (const p of plans) lines.push(p.name, `  ${p.title}`, `  ${facts(p)}`, ...p.problems.map((x) => `  Problem: ${x}`), "");
  lines.push(...notes.map((n) => `Note: ${n}`));
  return printable(`${lines.join("\n").trimEnd()}\n`);
}

const ruleLine = (r: PlanRule): string =>
  r.state === "in-force" ? `  - ${r.address} [${r.label}; ${r.phrase}] ${r.text}` : `  - ${r.address} [${r.state === "superseded" ? `replaced by ${r.supersededBy}` : r.state === "retired" ? "retired" : "not found"}]${r.text === null ? "" : ` ${r.text}`}`;

export function formatPlan({ plan, notes }: PlanReport): string {
  const lines = [plan.title, `${plan.path}: ${facts(plan)}`, ...plan.problems.map((x) => `Problem: ${x}`)];
  for (const slice of plan.slices) {
    lines.push("", `${slice.number === null ? "" : `${slice.number}. `}${slice.title}`, ...slice.rules.map(ruleLine));
    for (const d of slice.details) lines.push(indented(d.name === null ? d.text : `${d.name}: ${d.text}`, "  "));
  }
  // A file that has no slices to show is shown as it is (VIEW-04).
  if (plan.slices.length === 0 && plan.text !== null) lines.push("", plan.text.trimEnd());
  if (notes.length > 0) lines.push("", ...notes.map((n) => `Note: ${n}`));
  return printable(`${lines.join("\n")}\n`);
}

/** `speckeeper plans`: the project's plans with their progress, or one plan's slices. Reads only. */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({ args: [...args], options: { json: { type: "boolean", default: false } }, allowPositionals: true, strict: true });
  if (positionals.length > 1) throw new UsageError("name one plan, or none for the list");
  const project = await resolveProject(io.cwd);
  const name = positionals[0];
  if (name === undefined) {
    const list = await loadPlans(project);
    io.stdout(values.json ? JSON.stringify({ command: "plans", ok: true, ...list }, null, 2) + "\n" : formatPlans(list));
    return EXIT_OK;
  }
  const report = await loadPlan(project, name);
  if (report === null) throw new Error(`there is no plan ${JSON.stringify(name)} in ${PLANS_DIR}/; \`speckeeper plans\` lists them`);
  io.stdout(values.json ? JSON.stringify({ command: "plans", ok: true, ...report }, null, 2) + "\n" : formatPlan(report));
  return EXIT_OK;
}

export const plansCommand: Command = {
  name: "plans",
  usage: "speckeeper plans [<name>] [--json]",
  summary: "the plans in plans/ with how many of their rules are implemented; with a name, that plan's slices and the status of each rule",
  run,
};
