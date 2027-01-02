import { ANSWER_VALUES, PLANS_DIR, answerSlice, loadPlan, loadPlans } from "../plans/index.ts";
import type { AnswerSliceReport, AnswerValue, PlanList, PlanProgress, PlanReport, PlanRule, PlanSlice, PlanSummary } from "../plans/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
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

/** On a line of its own, and only when there is something to answer. */
const unanswered = (p: PlanSummary): string[] => (p.unanswered === 0 ? [] : [`Unanswered: ${plural(p.unanswered, "fully cited slice")}`]);

const answerText = (answer: Exclude<PlanSlice["answer"], null>): string =>
  answer === "unanswered" ? "Unanswered: were its decisions and domain model changes recorded, or were there none?" : `Answered ${answer.time.slice(0, 10)}: decisions ${answer.decisions}, domain model ${answer.domain}${answer.note === undefined ? "" : `. ${answer.note}`}`;

export function formatPlans({ plans, notes }: PlanList): string {
  const lines = plans.length === 0 ? [`No plans. A plan is a Markdown file in ${PLANS_DIR}/ at the project root, such as ${PLANS_DIR}/2026-01-31-search.md.`] : [];
  for (const p of plans) lines.push(p.name, `  ${p.title}`, `  ${facts(p)}`, ...unanswered(p).map((x) => `  ${x}`), ...p.problems.map((x) => `  Problem: ${x}`), "");
  lines.push(...notes.map((n) => `Note: ${n}`));
  return printable(`${lines.join("\n").trimEnd()}\n`);
}

const ruleLine = (r: PlanRule): string =>
  r.state === "in-force" ? `  - ${r.address} [${r.label}; ${r.phrase}] ${r.text}` : `  - ${r.address} [${r.state === "superseded" ? `replaced by ${r.supersededBy}` : r.state === "retired" ? "retired" : "not found"}]${r.text === null ? "" : ` ${r.text}`}`;

export function formatPlan({ plan, notes }: PlanReport): string {
  const lines = [plan.title, `${plan.path}: ${facts(plan)}`, ...unanswered(plan), ...plan.problems.map((x) => `Problem: ${x}`)];
  for (const slice of plan.slices) {
    lines.push("", `${slice.number === null ? "" : `${slice.number}. `}${slice.title}${slice.total === 0 ? "" : ` (${slice.implemented} of ${slice.total} implemented)`}`, ...(slice.answer === null ? [] : [`  ${answerText(slice.answer)}`]), ...slice.rules.map(ruleLine));
    for (const d of slice.details) lines.push(indented(d.name === null ? d.text : `${d.name}: ${d.text}`, "  "));
  }
  // A file that has no slices to show is shown as it is (VIEW-04).
  if (plan.slices.length === 0 && plan.text !== null) lines.push("", plan.text.trimEnd());
  if (notes.length > 0) lines.push("", ...notes.map((n) => `Note: ${n}`));
  return printable(`${lines.join("\n")}\n`);
}

export function formatAnswer(report: AnswerSliceReport): string {
  if (report.answer === null) return printable(`Nothing was kept: ${report.message}\n`);
  const { decisions, domain } = report.answer;
  return printable([`Slice ${report.slice} of ${report.plan} (${report.title}) is answered: decisions ${decisions}, domain model ${domain}.`, ...(report.replaced === null ? [] : [`  Before: decisions ${report.replaced.decisions}, domain model ${report.replaced.domain}.`]), ...report.notes.map((n) => `Note: ${n}.`)].map((l) => `${l}\n`).join(""));
}

function answerValue(given: string | undefined, flag: string): AnswerValue {
  const value = ANSWER_VALUES.find((v) => v === given);
  if (value === undefined) throw new UsageError(`--slice needs --decisions and --domain, each ${ANSWER_VALUES.join(" or ")}${given === undefined ? `: ${flag} is missing` : `, not ${flag} ${given}`}`);
  return value;
}

/** `speckeeper plans`: the project's plans with their progress, or one plan's slices. Writes only with `--slice`: the answer for that slice (BUILD-09). */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: { json: { type: "boolean", default: false }, slice: { type: "string" }, decisions: { type: "string" }, domain: { type: "string" }, note: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 1) throw new UsageError("name one plan, or none for the list");
  const name = positionals[0];
  const answering = values.slice !== undefined;
  if (!answering && (values.decisions ?? values.domain ?? values.note) !== undefined) throw new UsageError("--decisions, --domain and --note answer for a slice: name it with --slice <number>");
  if (answering) {
    if (name === undefined) throw new UsageError("--slice goes with a plan's name");
    if (!/^\d{1,6}$/.test(values.slice!)) throw new UsageError(`--slice ${values.slice}: give the slice's number`);
    const answer = { plan: name, slice: Number(values.slice), decisions: answerValue(values.decisions, "--decisions"), domain: answerValue(values.domain, "--domain"), note: values.note };
    const answered = await answerSlice(await resolveProject(io.cwd), answer);
    io.stdout(values.json ? JSON.stringify(answered, null, 2) + "\n" : formatAnswer(answered));
    return answered.ok ? EXIT_OK : EXIT_FAILED;
  }
  const project = await resolveProject(io.cwd);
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
  usage: "speckeeper plans [<name>] [--json]\n  speckeeper plans <name> --slice <number> --decisions recorded|none --domain recorded|none [--note <text>] [--json]",
  summary: "the plans in plans/ with how many of their rules are implemented; with a name, that plan's slices and the status of each rule; --slice answers for a finished slice whether its decisions and domain model changes were recorded",
  run,
};
