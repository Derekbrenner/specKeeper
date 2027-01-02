/**
 * The end of a slice (BUILD-07 to BUILD-09). Once every rule a slice names is
 * cited, two questions are open: which decisions were made while building it,
 * and what changed in the domain model. `completedSlices` asks them beside
 * the citation that completed the slice, `answerSlice` keeps the answers.
 *
 * They are kept in `.speckeeper/slice-answers.json`, by the plan's name and
 * the slice's number. It is committed like the evidence: the plan's file
 * stays a snapshot, and a clone knows what was answered. Nothing is ever
 * refused because an answer is missing.
 */
import { join } from "node:path";
import { z } from "zod";
import { domainOfRules } from "../context/index.ts";
import { loadSpecSet } from "../documents/index.ts";
import type { SpecLocation } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import { STATE_DIR } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import type { Acting } from "../requirements/index.ts";
import { withRun } from "../runs/index.ts";
import { readIfExists, replaceFile } from "../write/index.ts";
import type { ProjectLock } from "../write/index.ts";
import { PLANS_DIR, loadPlan, openPlans } from "./load.ts";

export const ANSWERS_PATH = `${STATE_DIR}/slice-answers.json`;
/** `recorded`: there were some and they are recorded. `none`: somebody looked and there were none. */
export const ANSWER_VALUES = ["recorded", "none"] as const;
export type AnswerValue = (typeof ANSWER_VALUES)[number];
export const MAX_ANSWER_NOTE_CHARS = 500;

const line = z.string().min(1).regex(/^[^\r\n\u2028\u2029]*$/, { error: "must be one line" });
const SliceAnswerSchema = z.strictObject({
  decisions: z.enum(ANSWER_VALUES),
  domain: z.enum(ANSWER_VALUES),
  /** Who answered, through which command or tool and when, as evidence keeps it for a citation. */
  by: z.enum(["person", "agent"]),
  tool: line,
  time: z.iso.datetime(),
  client: line.optional(),
  note: line.max(MAX_ANSWER_NOTE_CHARS).optional(),
});
export type SliceAnswer = z.infer<typeof SliceAnswerSchema>;
const AnswersFileSchema = z.strictObject({ schema: z.literal(1), plans: z.record(z.string(), z.record(z.string().regex(/^\d+$/), SliceAnswerSchema)) });
type AnswersFile = z.infer<typeof AnswersFileSchema>;

export interface SliceAnswers {
  readonly of: (plan: string, slice: number) => SliceAnswer | null;
  /** Why the file could not be read, in words; every slice then counts as not answered. */
  readonly problem: string | null;
}

const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

function parseAnswers(bytes: Uint8Array | null): AnswersFile | null {
  if (bytes === null) return { schema: 1, plans: {} };
  try {
    return AnswersFileSchema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch {
    return null;
  }
}

const UNREADABLE = `${ANSWERS_PATH} cannot be read, as after a merge that left both sides in it; correct it or restore it from Git`;

/** The answers as they are on disk. Never throws for what the file holds. */
export function readAnswers(location: Pick<SpecLocation, "projectRoot">): SliceAnswers {
  let file: AnswersFile | null = null;
  try {
    file = parseAnswers(readIfExists(join(location.projectRoot, ANSWERS_PATH)));
  } catch {
    // Not a file, or not one this user may open.
  }
  return { of: (plan, slice) => own(own(file?.plans ?? {}, plan) ?? {}, String(slice)) ?? null, problem: file === null ? UNREADABLE : null };
}

const AnswerSliceSchema = z.strictObject({
  plan: z.string().min(1),
  slice: z.int().min(0),
  decisions: z.enum(ANSWER_VALUES),
  domain: z.enum(ANSWER_VALUES),
  note: z.string().transform((s) => s.replace(/\s+/g, " ").trim()).pipe(z.string().min(1).max(MAX_ANSWER_NOTE_CHARS)).optional(),
});

export interface AnswerSliceInput {
  /** The plan's name, as `loadPlan` takes it. */
  readonly plan: string;
  readonly slice: number;
  readonly decisions: AnswerValue;
  readonly domain: AnswerValue;
  readonly note?: string | undefined;
}

export interface AnswerSliceOptions {
  /** Default: a person at the command line. */
  readonly acting?: Acting | undefined;
  readonly lock?: ProjectLock | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface AnswerSliceReport {
  readonly command: "plans";
  readonly ok: boolean;
  /** The plan's name; as given when there is no such plan. */
  readonly plan: string;
  readonly slice: number;
  /** The slice's title; null when it was refused. */
  readonly title: string | null;
  readonly answer: SliceAnswer | null;
  /** The answer this one took the place of. */
  readonly replaced: SliceAnswer | null;
  /** Why nothing was kept; null when it was. */
  readonly message: string | null;
  /** Worth knowing, such as rules of the slice that are still open. */
  readonly notes: readonly string[];
}

/**
 * Keeps the answer for one slice, as one run under the project's lock
 * (BUILD-09). Answering again replaces. Refused only when there is no such
 * plan or slice; a slice with open rules is answered too, and a note says so.
 * Throws `LockHeldError` when another command is writing.
 */
export async function answerSlice(project: Project, input: AnswerSliceInput, options: AnswerSliceOptions = {}): Promise<AnswerSliceReport> {
  const acting = options.acting ?? { via: "cli", tool: "plans" };
  const refuse = (message: string): AnswerSliceReport => ({ command: "plans", ok: false, plan: String(input.plan), slice: Number(input.slice), title: null, answer: null, replaced: null, message, notes: [] });
  const parsed = AnswerSliceSchema.safeParse(input);
  if (!parsed.success) return refuse(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const { plan: given, slice: number, decisions, domain, note } = parsed.data;
  const report = await loadPlan(project, given);
  if (report === null) return refuse(`there is no plan ${JSON.stringify(given)} in ${PLANS_DIR}/`);
  const { plan } = report;
  const slices = plan.slices.filter((s) => s.number === number);
  if (slices.length === 0) {
    const numbers = plan.slices.flatMap((s) => s.number ?? []);
    return refuse(`${plan.path} has no slice ${number}; ${numbers.length === 0 ? "none of its slices has a number" : `it has ${numbers.join(", ")}`}`);
  }

  const answer: SliceAnswer = {
    decisions,
    domain,
    by: acting.via === "agent" ? "agent" : "person",
    tool: acting.tool,
    time: (options.now?.() ?? new Date()).toISOString(),
    ...(acting.client === undefined ? {} : { client: acting.client.replace(/\s+/g, " ") }),
    ...(note === undefined ? {} : { note }),
  };
  const args = [plan.name, "--slice", String(number), "--decisions", decisions, "--domain", domain, ...(note === undefined ? [] : ["--note", note])];
  const replaced = await withRun(project, { command: acting.tool, args, lock: options.lock, now: options.now }, async () => keep(project, plan.name, number, answer));
  const open = slices.reduce((n, s) => n + s.total - s.implemented, 0);
  const notes = open === 0 ? [] : [`slice ${number} is not fully cited: ${open} of its ${slices.reduce((n, s) => n + s.total, 0)} rules ${open === 1 ? "is" : "are"} unimplemented, stale or missing. The answer is kept and holds once they are cited; answer again if that changes it`];
  return { command: "plans", ok: true, plan: plan.name, slice: number, title: slices[0]!.title, answer, replaced, message: null, notes };
}

/** Writes one answer and leaves the others. Call it while holding the project's lock. Returns the one it replaced. */
function keep(location: SpecLocation, plan: string, slice: number, answer: SliceAnswer): SliceAnswer | null {
  const sorted = <T>(entries: [string, T][], order: (a: string, b: string) => number): Record<string, T> => Object.fromEntries(entries.sort(([a], [b]) => order(a, b)));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const base = readIfExists(join(location.projectRoot, ANSWERS_PATH));
    const file = parseAnswers(base);
    // What others answered is in there: it is not written over.
    if (file === null) throw new Error(UNREADABLE);
    const slices = own(file.plans, plan) ?? {};
    const mine = sorted([...Object.entries(slices).filter(([n]) => n !== String(slice)), [String(slice), SliceAnswerSchema.parse(answer)]], (a, b) => Number(a) - Number(b));
    const plans = sorted([...Object.entries(file.plans).filter(([name]) => name !== plan), [plan, mine]], (a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const next = Buffer.from(JSON.stringify({ schema: 1, plans }, null, 2) + "\n", "utf8");
    if (replaceFile(location, ANSWERS_PATH, "state", base, next) === "written") return own(slices, String(slice)) ?? null;
  }
  throw new Error(`${ANSWERS_PATH} kept changing while it was being written`);
}

/** A fully cited slice nobody has answered for, and where to look for the answers (BUILD-07, BUILD-08). Given to agents as it is. */
export interface SliceComplete {
  /** The plan's name: what `answerSlice` takes. */
  readonly plan: string;
  readonly path: string;
  readonly slice: number;
  readonly title: string;
  /** How many rules it names, all implemented. */
  readonly rules: number;
  readonly open: readonly ("decisions" | "domain")[];
  /** Slugs of the domain model's entries that cite code in the files the slice's rules cite. */
  readonly concepts: readonly string[];
  readonly transitions: readonly string[];
  /** Addresses of the slice's rules that name no concept. Empty without a domain model. */
  readonly rules_without_concept: readonly string[];
  readonly next: string;
}

/** What a citation carries of the slices it completed. */
export interface CarriedSlices {
  readonly slice_complete: readonly SliceComplete[];
  /** Why the plans could not be looked at; null when they were. */
  readonly slice_note: string | null;
}

export const NO_SLICES: CarriedSlices = { slice_complete: [], slice_note: null };

/**
 * The slices that name a rule just cited, have no open rule left and no
 * answer yet, in plans that are not done (BUILD-07). A plan is only joined
 * with the specification when it names the rule.
 */
async function completedSlices(project: Project, address: string): Promise<SliceComplete[]> {
  const { plans } = await openPlans(project, address);
  const complete = plans.flatMap((plan) => plan.slices.flatMap((slice) => (slice.number !== null && slice.answer === "unanswered" && slice.rules.some((r) => r.address === address) ? [{ plan, slice, number: slice.number }] : [])));
  if (complete.length === 0) return [];
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  return complete.map(({ plan, slice, number }) => {
    const { concepts, transitions, rulesWithoutConcept } = domainOfRules(set, evidence, slice.rules.map((r) => r.address));
    return {
      plan: plan.name,
      path: plan.path,
      slice: number,
      title: slice.title,
      rules: slice.total,
      open: ["decisions", "domain"],
      concepts,
      transitions,
      rules_without_concept: rulesWithoutConcept,
      next: `Slice ${number} of ${plan.path} is fully cited: record the decisions made while building it with record_decisions and what it changed in the domain model with record_domain, then call answer_slice with plan ${JSON.stringify(plan.name)}, slice ${number}, and decisions and domain each as recorded or none.`,
    };
  });
}

/** `completedSlices` beside a citation: whatever goes wrong is a note, never the citation's failure. */
export async function slicesBeside(project: Project, address: string): Promise<CarriedSlices> {
  try {
    return { slice_complete: await completedSlices(project, address), slice_note: null };
  } catch (e) {
    return { slice_complete: [], slice_note: `the plans were not looked at: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** The lines a command prints about slices that are complete; none when there is nothing to say. */
export function formatSlices({ slice_complete: slices, slice_note: note }: CarriedSlices): string[] {
  const named = (title: string, items: readonly string[]): string[] => (items.length > 0 ? [`  ${title}: ${items.join(", ")}`] : []);
  return [
    ...slices.flatMap((s) => [
      `Slice ${s.slice} of ${s.path} (${s.title}) is fully cited: ${s.rules} of ${s.rules} ${s.rules === 1 ? "rule" : "rules"}. Open: ${s.open.join(", ")}.`,
      ...named("Concepts that cite the same files", s.concepts),
      ...named("Transitions that cite the same files", s.transitions),
      ...named("Rules that name no concept", s.rules_without_concept),
      `  Record both, then: speckeeper plans ${/^[\w.-]+$/.test(s.plan) ? s.plan : `'${s.plan.replaceAll("'", "'\\''")}'`} --slice ${s.slice} --decisions recorded|none --domain recorded|none`,
    ]),
    ...(note === null ? [] : [`Note: ${note}.`]),
  ];
}
