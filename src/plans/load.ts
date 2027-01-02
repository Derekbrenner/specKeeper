/**
 * The project's plans, joined with the requirements they name. Every number
 * is worked out from the specification each time (VIEW-03). Only reads.
 */
import { lstat, readdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { archivedRules, formatAddress, loadSpecSet, parseAddress } from "../documents/index.ts";
import type { SpecSet } from "../documents/index.ts";
import { readInside } from "../evidence/index.ts";
import type { Project } from "../project/index.ts";
import { loadRequirements, statusPhrase } from "../requirements/index.ts";
import type { Requirement, RequirementLabel, RequirementStatus } from "../requirements/index.ts";
import { readAnswers } from "./answers.ts";
import type { SliceAnswer, SliceAnswers } from "./answers.ts";
import { parsePlan } from "./parse.ts";
import type { ParsedPlan, PlanDetail, PlanStatus } from "./parse.ts";

/** Where plans are, at the project root. */
export const PLANS_DIR = "plans";
/** A larger file is listed and not read. */
export const MAX_PLAN_BYTES = 256 * 1024;
/** Beyond this many files, those whose names sort last are read: names start with the date. */
export const MAX_PLANS = 500;

/** A rule a plan names, as the specification has it now. */
export interface PlanRule {
  readonly address: string;
  /** `unknown`: the specification has no rule with this address. */
  readonly state: "in-force" | "superseded" | "retired" | "unknown";
  /** The wording: the present one, or for a rule in History its last. Null when unknown. */
  readonly text: string | null;
  /** The three below are null unless the rule is in force. */
  readonly label: RequirementLabel | null;
  readonly status: RequirementStatus | null;
  readonly phrase: string | null;
  /** The address of the rule that took its place. */
  readonly supersededBy: string | null;
  /** What is wrong with naming it, in words; null when it is in force. */
  readonly problem: string | null;
}

export interface PlanSlice {
  readonly number: number | null;
  readonly title: string;
  readonly rules: readonly PlanRule[];
  readonly details: readonly PlanDetail[];
  /** How many of its distinct rules are implemented, of how many (VIEW-06). */
  readonly implemented: number;
  readonly total: number;
  /**
   * What was answered for its decisions and domain model (BUILD-09), also
   * ahead of its last citation. Without an answer: `unanswered` when every
   * rule it names is implemented, and null while one is not, when it has no
   * number to be answered by, or when the plan is done: nobody is asked then.
   */
  readonly answer: SliceAnswer | "unanswered" | null;
}

/** Over the distinct rules a plan names. The four counts add up to `total`. */
export interface PlanProgress {
  readonly total: number;
  /** With code cited that is still there, a test named or not. */
  readonly implemented: number;
  readonly unimplemented: number;
  /** Cited once, and the citation no longer holds: not counted as implemented. */
  readonly stale: number;
  /** No longer in force, or not known. */
  readonly missing: number;
}

export interface PlanSummary {
  /** The file's name without `.md`: what a plan is asked for by. */
  readonly name: string;
  readonly path: string;
  readonly title: string;
  readonly status: PlanStatus | null;
  readonly written: string | null;
  readonly finished: string | null;
  readonly sliceCount: number;
  /** How many slices are fully cited and not answered for (BUILD-09). None once the plan is done. */
  readonly unanswered: number;
  readonly progress: PlanProgress;
  readonly problems: readonly string[];
}

export interface Plan extends PlanSummary {
  readonly slices: readonly PlanSlice[];
  /** The file as it is; null when it could not be read. */
  readonly text: string | null;
}

export interface PlanList {
  /** Newest first. */
  readonly plans: readonly PlanSummary[];
  /** What could not be read, and so may be missing from the counts. */
  readonly notes: readonly string[];
}

export interface PlanReport {
  readonly plan: Plan;
  readonly notes: readonly string[];
}

const nameOf = (file: string): string => file.replace(/\.md$/i, "");

async function planFiles(projectRoot: string): Promise<{ files: string[]; notes: string[] }> {
  const dir = join(projectRoot, PLANS_DIR);
  try {
    // A folder that is a link may lead out of the project, so it is not looked into.
    if (relative(await realpath(projectRoot), await realpath(dir)).toLowerCase() !== PLANS_DIR) return { files: [], notes: [`${PLANS_DIR}/ is a link and is not followed`] };
    const files = (await readdir(dir, { withFileTypes: true })).filter((e) => !e.isDirectory() && !e.name.startsWith(".") && /\.md$/i.test(e.name)).map((e) => e.name).sort();
    const left = files.length - MAX_PLANS;
    return left > 0 ? { files: files.slice(left), notes: [`${PLANS_DIR}/ holds ${files.length} plans; the first ${left} by name are left out`] } : { files, notes: [] };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { files: [], notes: code === "ENOENT" || code === "ENOTDIR" ? [] : [`${PLANS_DIR}/ cannot be read: ${code ?? String(e)}`] };
  }
}

interface ReadPlan {
  readonly name: string;
  readonly path: string;
  readonly text: string | null;
  readonly parsed: ParsedPlan;
}

async function readPlan(projectRoot: string, file: string): Promise<ReadPlan> {
  const path = `${PLANS_DIR}/${file}`;
  const name = nameOf(file);
  const unread = (problem: string): ReadPlan => {
    const { written } = parsePlan("", name);
    return { name, path, text: null, parsed: { title: name, status: null, written, finished: null, slices: [], problems: [problem] } };
  };
  const size = (await lstat(join(projectRoot, path)).catch(() => null))?.size ?? 0;
  if (size > MAX_PLAN_BYTES) return unread(`It is larger than ${MAX_PLAN_BYTES / 1024} kB, so it is not read.`);
  const bytes = await readInside(projectRoot, path);
  if (bytes === null) return unread("It cannot be read, or it is a link, which is not followed.");
  const text = bytes.toString("utf8");
  return { name, path, text, parsed: parsePlan(text, name) };
}

type FindRule = (address: string) => PlanRule;

function finder(requirements: readonly Requirement[], set: SpecSet): FindRule {
  const inForce = new Map(requirements.map((r) => [r.address, r]));
  return (address) => {
    const nothing = { text: null, label: null, status: null, phrase: null, supersededBy: null };
    const r = inForce.get(address);
    if (r) return { ...nothing, address, state: "in-force", text: r.text, label: r.label, status: r.status, phrase: statusPhrase(r.status, r.marked), problem: null };
    const { documentId, localId } = parseAddress(address)!;
    const document = set.byId.get(documentId)?.[0];
    if (!document) return { ...nothing, address, state: "unknown", problem: `${address}: no document has the ID ${documentId}.` };
    const old = archivedRules(document).find((item) => item.id === localId);
    if (!old) return { ...nothing, address, state: "unknown", problem: `${address}: ${documentId} has no such rule.` };
    if (old.marker?.kind !== "superseded" || old.marker.target === null) return { ...nothing, address, state: "retired", text: old.text, problem: `${address} was retired: it is no longer in force.` };
    const by = formatAddress(documentId, old.marker.target);
    return { ...nothing, address, state: "superseded", text: old.text, supersededBy: by, problem: `${address} was replaced by ${by}.` };
  };
}

/** Counts each rule once, however many slices name it. */
export function progressOf(rules: readonly PlanRule[]): PlanProgress {
  const distinct = [...new Map(rules.map((r) => [r.address, r])).values()];
  const having = (...statuses: string[]): number => distinct.filter((r) => r.status !== null && statuses.includes(r.status)).length;
  const implemented = having("implemented", "test-named");
  const stale = having("stale");
  const missing = distinct.filter((r) => r.state !== "in-force").length;
  return { total: distinct.length, implemented, stale, missing, unimplemented: distinct.length - implemented - stale - missing };
}

function assemble(read: ReadPlan, find: FindRule, answers: SliceAnswers): Plan {
  const { parsed } = read;
  const slices = parsed.slices.map(({ addresses, ...slice }): PlanSlice => {
    const rules = addresses.map(find);
    const { implemented, total } = progressOf(rules);
    const given = slice.number === null ? null : answers.of(read.name, slice.number);
    return { ...slice, rules, implemented, total, answer: given ?? (parsed.status !== "done" && slice.number !== null && total > 0 && implemented === total ? "unanswered" : null) };
  });
  const rules = slices.flatMap((s) => s.rules);
  return {
    name: read.name,
    path: read.path,
    title: parsed.title,
    status: parsed.status,
    written: parsed.written,
    finished: parsed.finished,
    sliceCount: slices.length,
    unanswered: slices.filter((s) => s.answer === "unanswered").length,
    progress: progressOf(rules),
    problems: [...parsed.problems, ...new Set(rules.flatMap((r) => (r.problem === null ? [] : [r.problem])))],
    slices,
    text: read.text,
  };
}

/** For plans that name no rule: never called. */
const unnamed: FindRule = (address) => {
  throw new Error(`${address} was not looked up`);
};

/** Reads the requirements once for all the plans given; not at all when none names a rule. */
async function joined(project: Project, read: readonly ReadPlan[]): Promise<{ plans: Plan[]; notes: readonly string[] }> {
  if (read.length === 0) return { plans: [], notes: [] };
  const answers = readAnswers(project);
  const notes = answers.problem === null ? [] : [answers.problem];
  if (!read.some((p) => p.parsed.slices.some((s) => s.addresses.length > 0))) return { plans: read.map((p) => assemble(p, unnamed, answers)), notes };
  const [model, set] = await Promise.all([loadRequirements(project), loadSpecSet(project)]);
  const find = finder(model.requirements, set);
  return { plans: read.map((p) => assemble(p, find, answers)), notes: [...notes, ...model.notes] };
}

/** The plans not marked done, in full, by name; with an address only those that name it. The specification is read only when there is one. */
export async function openPlans(project: Project, address?: string): Promise<{ readonly plans: readonly Plan[]; readonly notes: readonly string[] }> {
  const { files, notes } = await planFiles(project.projectRoot);
  const read = (await Promise.all(files.map((file) => readPlan(project.projectRoot, file)))).filter(({ parsed }) => parsed.status !== "done" && (address === undefined || parsed.slices.some((s) => s.addresses.includes(address))));
  const found = await joined(project, read);
  return { plans: found.plans, notes: [...notes, ...found.notes] };
}

/** Every plan with its progress, newest first. A project without plans gives an empty list. */
export async function loadPlans(project: Project): Promise<PlanList> {
  const { files, notes } = await planFiles(project.projectRoot);
  const found = await joined(project, await Promise.all(files.map((file) => readPlan(project.projectRoot, file))));
  const key = (p: Plan): string => `${p.written ?? "0000-00-00"} ${p.name}`;
  const plans = found.plans.sort((a, b) => (key(a) < key(b) ? 1 : -1)).map(({ slices: _slices, text: _text, ...summary }) => summary);
  return { plans, notes: [...notes, ...found.notes] };
}

/**
 * One plan in full, by its name, with or without `.md` or the folder. Null
 * when there is none: a name is only ever compared with the files there are,
 * never made into a path.
 */
export async function loadPlan(project: Project, name: string): Promise<PlanReport | null> {
  const wanted = nameOf(name.replace(/^(?:\.\/)?plans\//, ""));
  const file = (await planFiles(project.projectRoot)).files.find((f) => nameOf(f) === wanted);
  if (file === undefined) return null;
  const { plans, notes } = await joined(project, [await readPlan(project.projectRoot, file)]);
  return { plan: plans[0]!, notes };
}
