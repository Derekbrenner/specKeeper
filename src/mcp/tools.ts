/**
 * The tools `speckeeper mcp` offers a coding agent. Their descriptions and
 * input schemas are what the agent reads to decide what to call, so they say
 * what each tool does, what it never does, and what its words mean.
 *
 * Every argument is untrusted (PRV-03): validated here against a strict
 * schema, then again by the action it is handed to. Nothing an argument
 * holds is ever executed, and a path can only name a file inside the project.
 * The project is the default one or a tracked one (projects.ts).
 * No tool calls a model, deletes anything, confirms an observed rule or
 * settles a dispute: those stay with a person.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { loadContext } from "../context/index.ts";
import type { PathInput } from "../context/index.ts";
import { MAX_TAG_KEY_CHARS, MAX_TAG_VALUE_CHARS, TAG_KEY_PATTERN } from "../documents/index.ts";
import { relativePathProblem } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { ANSWER_VALUES, MAX_ANSWER_NOTE_CHARS, PLANS_DIR, answerSlice, loadPlan, loadPlans } from "../plans/index.ts";
import type { PlanSummary } from "../plans/index.ts";
import { knownProjects, projectOverviews, realPath } from "../projects/index.ts";
import { CannotTrackError, trackFolder } from "../projects/track.ts";
import type { KnownProject, Launch } from "../projects/index.ts";
import { PLAYBOOK_TOOL, WORKFLOWS, WORKFLOW_TOOL, workflowText } from "../guide/index.ts";
import { basename } from "node:path";
import {
  MAX_EXAMPLES,
  MAX_NOTE_CHARS,
  MAX_QUOTE_CHARS,
  MAX_REFERENCES,
  MAX_TAG_TARGETS,
  MAX_TEXT_CHARS,
  STATUS_TAGS,
  addRequirement,
  coveredPaths,
  groupRequirements,
  loadRequirements,
  markImplemented,
  markUncited,
  tagFilters,
  tagRules,
} from "../requirements/index.ts";
import { findRequirement } from "../requirements/load.ts";
import type { CitedCode, RemovedRequirement, Requirement, RequirementsFilter } from "../requirements/index.ts";
import { LockHeldError } from "../write/index.ts";
import { AUTHORING_TOOLS, contextDomain, contextRule, domainDetail } from "./authoring.ts";
import { ToolError } from "./errors.ts";
import { named, selectProject } from "./projects.ts";
import type { JsonObject } from "./protocol.ts";
import { DIRTY, READ, WRITE, address, dirtyMessage, path, plain, project, writing } from "./shared.ts";
import type { ProjectTool, Tool } from "./shared.ts";

export { ToolError } from "./errors.ts";
export type { ToolErrorKind } from "./errors.ts";
export type { Tool, ToolContext } from "./shared.ts";

const STATUSES = STATUS_TAGS.map((s) => `${s.tag}: ${s.meaning}`).join(" ");
const LABELS = "confirmed: a person decided this, it is intent. observed: what the code did when a run read it, nobody decided on it. disputed: a person decided this and the code does otherwise.";
const ORIGINS = "hand (written or added by a person), agent (added through this server at a person's request), import (copied from another project), document or sync (written by a run that read the code), session.";

const tag = z.string().max(40).regex(/^[a-z][a-z0-9-]*$/);

const TAGS = "Tags are free metadata for planning, as values by dimension, such as {\"feature\": [\"combat\"], \"layer\": [\"domain\"]}. Any dimension works; feature is the usual one.";
const dimension = z.string().max(MAX_TAG_KEY_CHARS).regex(TAG_KEY_PATTERN);
const tagText = z.string().min(1).max(MAX_TAG_VALUE_CHARS);
const tagValuesInput = z.record(dimension, z.array(tagText).min(1).max(50));

/** The filters `list_requirements` and `summarize_requirements` share, apart from the status. */
const FILTERS = {
  label: z.array(z.enum(["confirmed", "observed", "disputed"])).max(3).optional().describe(`Keep requirements with one of these trust labels. Default: all. ${LABELS}`),
  origin: z.array(tag).max(10).optional().describe(`Keep requirements of one of these origins: ${ORIGINS} Pass ["agent"] to audit what agents added.`),
  document: z.array(z.string().max(100)).max(50).optional().describe("Keep requirements of these documents, by document ID such as combat.weapons."),
  paths: z.array(path).max(50).optional().describe("Keep requirements of the documents that cover these files or folders, relative to the project root, such as src/combat."),
  query: z.string().max(200).optional().describe("Words that must all occur in the requirement, its examples, its address or its document's title."),
  tags: tagValuesInput.optional().describe('Keep requirements with one of these values in each dimension named, such as {"feature": ["combat", "lasers"], "layer": ["domain"]}: combat or lasers, and domain. Values are compared exactly; summarize_requirements lists those in use.'),
  untagged: z.array(dimension).max(20).optional().describe('Keep requirements with no value in these dimensions, such as ["feature"]. A dimension named in tags as well keeps both: those values, or none.'),
};

const ListInput = z.strictObject({
  status: z.array(tag).max(10).optional().describe(`Keep requirements with one of these statuses. Default ["unimplemented"]. Pass ["any"] for every status. ${STATUSES}`),
  ...FILTERS,
  limit: z.int().min(1).max(200).optional().describe("How many to return at most. Default 50."),
  cursor: z.string().max(20).regex(/^\d+$/).optional().describe("The next_cursor of the previous page, to get the one after it."),
});

const SummaryInput = z.strictObject({
  by: dimension.optional().describe("The tag dimension to group by, such as feature. Leave it out to get only the dimensions and values in use."),
  status: z.array(tag).max(10).optional().describe("Count only requirements with one of these statuses. Default: every status."),
  ...FILTERS,
});

const TagInput = z.strictObject({
  targets: z.array(z.string().max(201)).min(1).max(MAX_TAG_TARGETS).describe("What to tag: requirements by address, such as combat.weapons#LASER-01, or by an ID only one rule in force has, and documents by ID, such as combat.weapons. A document's tags are defaults for all its requirements."),
  set: tagValuesInput.optional().describe('Values by dimension, such as {"feature": ["lasers"]}. They replace all values the target has in that dimension, so to add one, give the present ones too.'),
  remove: z.array(dimension).max(50).optional().describe("Dimensions the target is to have no value in, even when its document has a default there."),
  inherit: z.array(dimension).max(50).optional().describe("For requirements only: dimensions in which the document's default is to apply again."),
  allow_dirty: DIRTY,
});

const GetInput = z.strictObject({ address });

const ContextInput = z
  .strictObject({
    paths: z.array(path).max(50).optional().describe("Files or folders you are about to change, relative to the project root."),
    query: z.string().max(200).optional().describe("Words to search rules for; all must occur."),
    detail: domainDetail,
  })
  .refine((v) => (v.paths?.length ?? 0) > 0 || (v.query ?? "").trim() !== "", { error: "give paths, a query, or both" });

const PlansInput = z.strictObject({
  plan: z.string().min(1).max(300).optional().describe("One plan by its name, the file's name without .md, such as 2026-01-31-search: returns its slices with every rule they name. Leave it out for the list."),
  limit: z.int().min(1).max(200).optional().describe("How many plans to list at most. Default 50."),
  cursor: z.string().max(20).regex(/^\d+$/).optional().describe("The next_cursor of the previous page, to get the one after it."),
});

const AnswerInput = z.strictObject({
  plan: z.string().min(1).max(300).describe("The plan's name, as slice_complete and list_plans give it: the file's name without .md, such as 2026-01-31-search."),
  slice: z.int().min(0).max(999_999).describe("The slice's number, as in its heading."),
  decisions: z.enum(ANSWER_VALUES).describe("recorded: the decisions made while building the slice are recorded with record_decisions. none: you looked and there were none."),
  domain: z.enum(ANSWER_VALUES).describe("recorded: what the slice changed in the domain model is recorded with record_domain. none: you looked and nothing changed."),
  note: z.string().min(1).max(MAX_ANSWER_NOTE_CHARS).optional().describe("Anything worth keeping about the answer, in a line."),
});

const text = (what: string) => z.string().max(MAX_TEXT_CHARS).describe(what);
const AddInput = z.strictObject({
  document: z.string().max(100).describe("The ID of the document to add to, such as combat.weapons: lower case words joined by dots. If no document has this ID one is created, at specs/combat/weapons.md for this example. Use list_requirements or get_context first to find the document that already covers the subject."),
  text: text("The requirement: one sentence of observable behavior, on one line. It must not start with braces."),
  examples: z.array(text("One concrete example on one line, with values: Given a laser hit on tick 42, target health drops by 10 on tick 42.")).min(1).max(MAX_EXAMPLES).describe("At least one example of the requirement."),
  prefix: z.string().max(100).optional().describe("A short upper-case tag for the behavior, such as LASER; the next free ID with it is allocated (LASER-02). Rules about the same thing share a prefix. Default: taken from the document's name."),
  id: z.string().max(100).optional().describe("An exact ID such as LASER-02, instead of a prefix. Refused when it is in use or was ever used."),
  title: z.string().max(200).optional().describe("Only when the document is created: its title."),
  paths: z.array(path).max(MAX_REFERENCES).optional().describe("Only when the document is created: globs naming the code it covers, such as src/combat/**."),
  tags: tagValuesInput.optional().describe(`Tags for the requirement. ${TAGS} The document's own tags apply without being repeated. Use values already in use where they fit (summarize_requirements lists them).`),
  note: z.string().max(MAX_NOTE_CHARS).optional().describe("Why it is added, such as the user's request in a few words. Kept in the audit trail, not in the document."),
  allow_dirty: DIRTY,
});

const MarkInput = z.strictObject({
  address: address.optional().describe("The rule to cite code for, such as combat.weapons#LASER-01, or LASER-01 alone when one rule in force has that ID; the result names the address taken. Required unless uncited is given."),
  uncited: z
    .enum(["mark", "unmark"])
    .optional()
    .describe(
      "Only when the user asked for it: mark rules implemented without citing code (mark), or take such marks back (unmark). Names the rules with address, targets, or all, narrowed by tags, label, status and query. No code or tests go with it. " +
        "A rule marked this way shows as implemented with the note that no code is cited, and never as stale, because nothing is compared with the code. Rules that cite code already are left alone, by mark and by unmark.",
    ),
  targets: z.array(z.string().max(201)).max(MAX_TAG_TARGETS).optional().describe("With uncited: rules by address, or by an ID only one rule in force has, and whole documents by ID, such as combat.weapons."),
  all: z.boolean().optional().describe("With uncited and no address or targets: every rule the filters keep."),
  tags: tagValuesInput.optional().describe('With uncited: keep rules with one of these values in each dimension named, such as {"feature": ["combat"]}.'),
  label: z.array(z.enum(["confirmed", "observed", "disputed"])).max(3).optional().describe("With uncited: keep rules with one of these trust labels."),
  status: z.array(tag).max(10).optional().describe("With uncited: keep rules with one of these statuses, as recorded; no cited file is read."),
  query: z.string().max(200).optional().describe("With uncited: words that must all occur in the rule, its examples, its address or its document's title."),
  code: z
    .array(
      z.strictObject({
        path: path.describe("The source file, relative to the project root."),
        start_line: z.int().min(1).describe("First line of the code that carries the behavior, counting from 1."),
        end_line: z.int().min(1).describe("Last line, inclusive."),
        quote: z.string().min(1).max(MAX_QUOTE_CHARS).describe("Text copied from inside those lines: the statement that shows the behavior. Exact, apart from indentation and line endings."),
      }),
    )
    .min(1)
    .max(MAX_REFERENCES)
    .optional()
    .describe("Where the code implements the requirement. Replaces what was cited before. Leave out to keep the recorded citations and only name tests."),
  tests: z
    .array(z.strictObject({ path: path.describe("The test file, relative to the project root."), name: z.string().min(1).max(500).describe("The test's name exactly as written in the file.") }))
    .max(MAX_REFERENCES)
    .optional()
    .describe("Tests that cover the requirement. With at least one the status is test-named, which means the test exists, not that it passes. Replaces the tests named before."),
  note: z.string().max(MAX_NOTE_CHARS).optional().describe("Anything worth keeping about how it was implemented."),
});

/** A requirement as a list shows it: what an agent needs to pick one, and no more. */
function compact(r: Requirement): JsonObject {
  return {
    address: r.address,
    label: r.label,
    status: r.status,
    origin: r.origin,
    text: r.text,
    examples: [...r.examples],
    ...(Object.keys(r.tags).length > 0 ? { tags: plain(r.tags) } : {}),
    ...(r.code.length > 0 ? { code: r.code.map((c) => `${c.path}:${c.lines[0]}-${c.lines[1]}${c.state === "moved" ? ` (now ${c.now![0]}-${c.now![1]})` : c.state === "missing" ? " (gone)" : ""}`) } : {}),
    ...(r.tests.length > 0 ? { tests: r.tests.map((t) => `${t.path} "${t.name}"${t.state === "missing" ? " (not found)" : ""}`) } : {}),
    ...(r.notes.length > 0 ? { notes: [...r.notes] } : {}),
    // On the work list: new, never built; changed, built for the wording under `was` (PLAN-04).
    ...(r.change === null ? {} : { change: r.change }),
    ...(r.change === "changed" && r.replaces ? { was: { address: r.replaces.address, text: r.replaces.text, implemented_today_by: r.replaces.code.map(codeAt) } } : {}),
    ...(r.marked ? { marked_without_citation: { by: r.implemented!.by, tool: r.implemented!.tool, time: r.implemented!.time } } : {}),
  };
}

const codeAt = (c: CitedCode): string => `${c.path}:${c.lines[0]}-${c.lines[1]}${c.state === "moved" ? ` (now ${c.now![0]}-${c.now![1]})` : c.state === "missing" ? " (gone)" : ""}`;

/** A removed rule whose cited code is still there: code to remove (PLAN-03). */
function compactRemoved(r: RemovedRequirement): JsonObject {
  return {
    address: r.address,
    change: "remove",
    text: r.text,
    ...(Object.keys(r.tags).length > 0 ? { tags: plain(r.tags) } : {}),
    code_to_remove: r.code.map(codeAt),
    ...(r.tests.length > 0 ? { tests: r.tests.map((t) => `${t.path} "${t.name}"${t.state === "missing" ? " (not found)" : ""}`) } : {}),
    removed: r.removed.time,
    ...(r.removed.note === undefined ? {} : { note: r.removed.note }),
  };
}

const planFacts = (p: PlanSummary): JsonObject =>
  plain({ name: p.name, path: p.path, title: p.title, status: p.status, written: p.written, ...(p.finished === null ? {} : { finished: p.finished }), slices: p.sliceCount, unanswered_slices: p.unanswered, rules: p.progress, ...(p.problems.length > 0 ? { problems: p.problems } : {}) });

/** One page may be about this long as JSON, so that it fits in an agent's context. */
const MAX_PAGE_CHARS = 40_000;

/** The shared filter arguments as the requirements model takes them. */
async function filterFrom(found: Project, input: Omit<z.infer<typeof SummaryInput>, "by" | "status">, status: readonly string[] | undefined): Promise<RequirementsFilter> {
  const pairs = Object.entries(input.tags ?? {}).flatMap(([key, values]) => values.map((v) => [key, v] as const));
  return {
    status,
    label: input.label,
    origin: input.origin,
    document: input.document,
    paths: await coveredPaths(found, insidePaths(input.paths)),
    tags: tagFilters(pairs, input.untagged),
    text: input.query ?? null,
  };
}

function insidePaths(paths: readonly string[] | undefined): string[] {
  return (paths ?? []).map((p) => {
    const given = p.replace(/^\.\//, "").replace(/\/+$/, "");
    const problem = given === "" || given === "." ? null : relativePathProblem(given);
    if (problem) throw new ToolError("invalid-input", `the path ${JSON.stringify(p)} ${problem}; give paths relative to the project root, inside it`);
    return given === "" ? "." : given;
  });
}

const PROJECT_TOOLS: readonly ProjectTool[] = [
  {
    name: "list_requirements",
    title: "List requirements",
    description:
      "Lists the project's requirements (the rules of its specification), by default those that are not implemented yet. Call it with no arguments to see what is left to build. " +
      "Each has an address, a trust label, an implementation status, its text and examples, and the code and tests it cites. " +
      "One that is not implemented says how it got on the list in change: new, no code was ever written for it; changed, a person reworded it, and was holds the wording before and the code that implements that wording today, which is what to change. " +
      "to_remove lists rules a person removed whose cited code is still there: code to take out. Read all three before planning a change. " +
      `Labels: ${LABELS} Statuses: ${STATUSES} A status says nothing about whether tests pass: SpecKeeper never runs them. ` +
      "Read-only. Results are paged: when next_cursor is not null, call again with it.",
    input: ListInput,
    annotations: READ,
    call: async (input: z.infer<typeof ListInput>, context) => {
      const found = await project(context, false);
      const status = input.status === undefined ? ["unimplemented"] : input.status.includes("any") ? undefined : input.status;
      const model = await loadRequirements(found, { filter: await filterFrom(found, input, status) });
      const from = Number(input.cursor ?? "0");
      const page: JsonObject[] = [];
      let size = 0;
      for (const r of model.requirements.slice(from, from + (input.limit ?? 50))) {
        const item = compact(r);
        size += JSON.stringify(item).length;
        if (page.length > 0 && size > MAX_PAGE_CHARS) break;
        page.push(item);
      }
      const next = from + page.length;
      return {
        project: found.id,
        counts: { total: model.counts.total, by_status: { ...model.counts.status }, by_label: { ...model.counts.label } },
        matched: model.matched,
        returned: page.length,
        next_cursor: next < model.matched ? String(next) : null,
        requirements: page,
        // No rules in force and few, so they come with every page.
        ...(model.toRemove.length > 0 ? { to_remove: model.toRemove.map(compactRemoved) } : {}),
        ...(model.notes.length > 0 ? { notes: [...model.notes] } : {}),
      };
    },
  },
  {
    name: "summarize_requirements",
    title: "Count requirements by tag",
    description:
      "Counts the project's requirements per value of a tag dimension, by status and by label: what is left per feature, for planning. Give by: \"feature\", or any other dimension. " +
      "The group with value null holds the requirements without a value there. A requirement with several values is counted in each of their groups, so the groups can add up to more than total, which counts each once; multi_valued says how many there are. A status or label with no requirement is absent. " +
      "Always lists the dimensions and values in use as well, so call it without arguments to find out what there is to group and filter by. The same filters as list_requirements apply to the counts. Read-only.",
    input: SummaryInput,
    annotations: READ,
    call: async (input: z.infer<typeof SummaryInput>, context) => {
      const found = await project(context, false);
      const model = await loadRequirements(found, { filter: await filterFrom(found, input, input.status?.includes("any") ? undefined : input.status) });
      const grouped = input.by === undefined ? null : groupRequirements(model.requirements, input.by, found.tagDimensions);
      return plain({
        project: found.id,
        dimensions: model.dimensions.map((d) => ({
          key: d.key,
          ...(d.description === null ? {} : { description: d.description }),
          declared: d.declared,
          only_listed_values: d.restricted,
          values: d.values.map((v) => ({ value: v.value, requirements: v.rules })),
          untagged: d.untagged,
        })),
        ...(grouped === null
          ? {}
          : {
              by: grouped.dimension,
              total: { requirements: grouped.total.rules, by_status: grouped.total.status, by_label: grouped.total.label },
              multi_valued: grouped.multiValued,
              groups: grouped.groups.map((g) => ({ value: g.value, requirements: g.rules, by_status: g.status, by_label: g.label })),
            }),
        ...(model.notes.length > 0 ? { notes: model.notes } : {}),
      });
    },
  },
  {
    name: "get_requirement",
    title: "Get one requirement",
    description:
      "Returns one requirement in full by its address: label, status, text, examples, every cited source with whether its quote is still there, the tests named for it, who added it and how, and whether the cited code is committed or only in the working tree. For a cited quote that is gone, lost shows the change that removed it, as the lines before and after. Read-only.",
    input: GetInput,
    annotations: READ,
    call: async (input: z.infer<typeof GetInput>, context) => {
      const found = await findRequirement(await project(context, false), input.address);
      if (!found.ok) throw new ToolError("not-found", found.candidates.length > 0 ? found.message : `${found.message}; list_requirements shows the addresses there are`);
      return plain({ requirement: found.requirement, ...(found.taken === null ? {} : { taken: found.taken }) });
    },
  },
  {
    name: "get_context",
    title: "Rules for the code you are working on",
    description:
      "Returns the rules that cover the given files or folders, or that match the given words: what `speckeeper context` prints. Call it before changing code, to learn what was decided about it. " +
      "A confirmed rule is intent: keep the code doing it. An observed rule is only what the code did at a commit. A disputed rule is intent the code currently contradicts. " +
      "Each rule carries its implementation status as well. Tests are named, never run. " +
      "When the project has a domain model, domain comes first with the part of it these files and rules touch, lean by default: concepts with their stored state, derived properties, relations and under invariants the addresses of the rules that always hold for them, actors, and transitions with the addresses of the rules that govern them. Keep those rules true as well; touched_by says why an entry is there. Summaries are left to load_world and list_domain. " +
      'Another entry is named only by its slug and a rule by its address. detail asks for more, such as detail: ["rules"]: rules adds domain.invariants, the rules those addresses name with their text, from whichever documents own them, each once (one that is among documents already is only named there); code adds the code the entries cite; mentions adds the addresses of the rules that name each concept and actor. inspect_concept gives everything about one entry. Read-only.',
    input: ContextInput,
    annotations: READ,
    call: async (input: z.infer<typeof ContextInput>, context) => {
      const found = await project(context, false);
      const paths: PathInput[] = [];
      for (const given of insidePaths(input.paths)) {
        const at = given === "." ? "" : given;
        const there = await stat(join(found.projectRoot, at)).catch(() => null);
        paths.push({ path: at, tree: there === null || there.isDirectory(), ...(there === null ? { missing: true } : {}) });
      }
      const query = (input.query ?? "").trim();
      const report = await loadContext(found, { paths, text: query === "" ? null : query, ...(input.detail === undefined ? {} : { detail: input.detail }) });
      return plain({
        // What the rules are about comes before the rules (ONT-01).
        ...(report.domain === null ? {} : { domain: contextDomain(report.domain) }),
        documents: report.documents.map((d) => ({
          id: d.id,
          title: d.title,
          path: d.path,
          rules: d.rules.map(contextRule),
        })),
        notes: report.notes,
      });
    },
  },
  {
    name: "list_plans",
    title: "List plans and their progress",
    description:
      `Lists the plans in the project's ${PLANS_DIR}/ folder, newest first: title, status (draft, approved or done), date, and how many of the rules each names are implemented. With plan, returns that plan's slices in order, each with its rules, their wording, label and implementation status, and the slice's files, approach and tests. ` +
      "A plan says how and in what order rules are built. It is not a rule itself, and nobody maintains it once it is done. The counts are worked out from the specification at every call: implemented counts rules with code cited that is still there, stale and missing (replaced, retired or unknown) rules are counted apart. " +
      "Each slice has implemented of total, and answer: null while a rule of it is not implemented or when the plan is done and nobody answered, unanswered once all are and nobody has said whether its decisions and domain model changes were recorded (answer_slice does), and otherwise the answer given; unanswered_slices counts them. " +
      "What is not as a plan should be is in problems. Read-only: to build a plan, mark each rule with mark_implemented and leave the plan's file to say what was planned.",
    input: PlansInput,
    annotations: READ,
    call: async (input: z.infer<typeof PlansInput>, context) => {
      const found = await project(context, false);
      if (input.plan !== undefined) {
        const report = await loadPlan(found, input.plan);
        if (report === null) throw new ToolError("not-found", `there is no plan ${JSON.stringify(input.plan)} in ${PLANS_DIR}/; list_plans without plan shows the names`);
        const { plan, notes } = report;
        return plain({
          plan: {
            ...planFacts(plan),
            slices: plan.slices.map((s) => ({
              number: s.number,
              title: s.title,
              implemented: s.implemented,
              total: s.total,
              answer: s.answer,
              rules: s.rules.map((r) => (r.state === "in-force" ? { address: r.address, label: r.label, status: r.status, text: r.text } : { address: r.address, status: null, no_longer_in_force: r.problem, ...(r.supersededBy === null ? {} : { superseded_by: r.supersededBy }) })),
              details: s.details.map((d) => (d.name === null ? d.text : `${d.name}: ${d.text}`)),
            })),
            // Without slices the text is all there is to show.
            ...(plan.slices.length === 0 && plan.text !== null ? { text: plan.text.slice(0, MAX_PAGE_CHARS) } : {}),
          },
          ...(notes.length > 0 ? { notes } : {}),
        });
      }
      const { plans, notes } = await loadPlans(found);
      const from = Number(input.cursor ?? "0");
      const page = plans.slice(from, from + (input.limit ?? 50));
      const next = from + page.length;
      return plain({ total: plans.length, returned: page.length, next_cursor: next < plans.length ? String(next) : null, plans: page.map(planFacts), ...(notes.length > 0 ? { notes } : {}) });
    },
  },
  {
    name: "add_requirement",
    title: "Add a requirement",
    description:
      "Adds one requirement to the specification, with at least one example, when the user has asked for it or agreed to it. It is written as a confirmed rule: adding it at the user's request is the user's decision, so it needs no separate approval. " +
      "It starts unimplemented. The spec file is changed in the working tree and nothing is committed. The call is recorded with this tool's name, so the user can list and review what agents added. " +
      "Do not use it to record what the code happens to do, to reword or remove an existing rule, to confirm an observed rule or to settle a dispute: those are the user's own decisions, made with `speckeeper confirm`, `speckeeper resolve` or by editing the document. " +
      "To add several at once, or to record what existing code does, use add_requirements instead. " +
      "Refused when the same sentence is already a rule of the document, when the ID is taken, and, unless allow_dirty is true, when a person has edited the spec file and not committed it.",
    input: AddInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    call: async (input: z.infer<typeof AddInput>, context) => {
      const found = await project(context, true);
      const { allow_dirty: allowDirty, ...rest } = input;
      const report = await addRequirement(found, rest, {
        acting: { via: "agent", tool: "mcp.add_requirement", client: context.client ?? undefined },
        ...writing(context, found),
        allowDirty: allowDirty === true,
        yes: true,
        now: context.now,
      });
      if (!report.ok || report.address === null) {
        const dirty = report.write.filesSkipped.some((f) => f.reason === "uncommitted-changes");
        const message = dirtyMessage(report.message ?? "nothing was added");
        throw new ToolError(dirty ? "uncommitted-changes" : "refused", message);
      }
      return {
        ok: true,
        address: report.address,
        document: report.documentId,
        path: report.path,
        document_created: report.documentCreated,
        label: report.label,
        status: report.status,
        origin: report.origin,
        ...(Object.keys(report.tags).length > 0 ? { tags: plain(report.tags) } : {}),
        ...(report.notes.length > 0 ? { notes: [...report.notes] } : {}),
        next: `When the code is written, call mark_implemented for ${report.address} with the lines that implement it${context.selected.isDefault ? "" : `, and project: ${JSON.stringify(context.selected.id ?? context.selected.path)}`}.`,
      };
    },
  },
  {
    name: "tag_requirements",
    title: "Tag requirements",
    description:
      `Sets or removes tags on existing requirements, or on a document for all its requirements. ${TAGS} ` +
      "Use it to organize the specification when the user asks for that, with values already in use where they fit (summarize_requirements lists them). A tag changes neither what a requirement says nor its label or status. " +
      "Only the spec files' front matter changes, in the working tree; nothing is committed, and the call is recorded with this tool's name. " +
      "Nothing is written when a target does not exist or is archived, or when the project lists the values a dimension may have and the value is not one of them.",
    input: TagInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    call: async (input: z.infer<typeof TagInput>, context) => {
      const found = await project(context, true);
      const { allow_dirty: allowDirty, ...rest } = input;
      const report = await tagRules(found, rest, {
        acting: { via: "agent", tool: "mcp.tag_requirements", client: context.client ?? undefined },
        ...writing(context, found),
        allowDirty: allowDirty === true,
        yes: true,
        now: context.now,
      });
      const results = plain({ results: report.results })["results"]!;
      if (!report.ok) {
        const dirty = report.write.filesSkipped.some((f) => f.reason === "uncommitted-changes");
        const message = report.message ?? [...new Set(report.results.flatMap((r) => (r.message === null ? [] : [r.message])))].join("; ");
        // Files are written one by one, so with several of them some targets may have been tagged.
        throw new ToolError(dirty ? "uncommitted-changes" : "refused", dirtyMessage(message), { results });
      }
      return { ok: true, results, ...(report.notes.length > 0 ? { notes: [...report.notes] } : {}) };
    },
  },
  {
    name: "mark_implemented",
    title: "Mark a requirement implemented",
    description:
      "Records the code that implements a confirmed requirement, and optionally the tests that cover it, after you have written them. " +
      "Every reference is checked before anything is recorded: the file exists, the lines are in it and the quote is inside those lines; a test's file exists and holds a test of that name. " +
      "If one does not hold, nothing is recorded and the reason is returned, so that you can correct it. The code may be uncommitted: whether it was committed is recorded as information. " +
      "With code only the status becomes implemented. With at least one test it becomes test-named, which means a test was created, never that it passes: no test is run. " +
      "Calling it again replaces the citations, which is how a wrong one is corrected. It cannot clear them; the user does that with `speckeeper implement <address> --clear`. " +
      "An observed rule that cites no code yet, such as one typed into the file, can be cited too. Otherwise refused for an observed rule (the user confirms it first) and for a disputed rule (the user settles the dispute first). Only the evidence file changes; the specification text does not. " +
      "Citations of other rules whose code only moved are repaired with it, without a model: repaired lists each with the place before and after, and ambiguous those whose quote is now in several files, which you cite again. " +
      "When it was the last open rule of a slice of a plan that is not done, slice_complete says so: what is still to be answered (decisions, domain), the concepts and transitions that cite code in the files the slice's rules cite, and under rules_without_concept the slice's rules that name no concept. Do what its next says, and answer with answer_slice. " +
      "When the user asks to mark rules implemented without citations, pass uncited: \"mark\" with address, targets (rules or whole documents) or all, and filters; uncited: \"unmark\" takes such marks back. Never do that unasked: it records the user's word, not a check. Citing code later for a rule marked so replaces the mark.",
    input: MarkInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    call: async (input: z.infer<typeof MarkInput>, context) => {
      const found = await project(context, true);
      const acting = { via: "agent" as const, tool: "mcp.mark_implemented", client: context.client ?? undefined };
      if (input.uncited !== undefined) {
        if (input.code !== undefined || input.tests !== undefined) throw new ToolError("invalid-input", "uncited marks rules without a citation: leave code and tests out, or leave uncited out to cite code");
        const targets = [...(input.address === undefined ? [] : [input.address]), ...(input.targets ?? [])];
        if (targets.length === 0 && input.all !== true) throw new ToolError("invalid-input", "name the rules with address or targets, or pass all: true with the filters");
        const filter = await filterFrom(found, { tags: input.tags, label: input.label, query: input.query }, input.status);
        const marked = await markUncited(
          found,
          { implemented: input.uncited === "mark", ...(targets.length > 0 ? { targets } : { all: true }), ...(input.note === undefined ? {} : { note: input.note }) },
          filter,
          { acting, yes: true, now: context.now, lock: writing(context, found).lock },
        );
        const skipped = marked.skipped.map((k) => ({ address: k.address, reason: k.reason }));
        if (!marked.ok) throw new ToolError(marked.write.filesSkipped.length > 0 ? "failed" : "refused", marked.message ?? "nothing was marked", { skipped });
        return plain({
          ok: true,
          outcome: marked.outcome,
          status: marked.outcome === "marked" ? "implemented" : "unimplemented",
          status_means: marked.outcome === "marked" ? "implemented on the user's word: no code is cited and nothing is compared with the code" : "not implemented: the mark was taken back",
          changed: [...marked.changed],
          ...(marked.taken.length > 0 ? { taken: marked.taken } : {}),
          ...(skipped.length > 0 ? { skipped } : {}),
        });
      }
      if (input.address === undefined) throw new ToolError("invalid-input", "address: name the rule to cite code for");
      if (input.targets !== undefined || input.all !== undefined || input.tags !== undefined || input.label !== undefined || input.status !== undefined || input.query !== undefined) throw new ToolError("invalid-input", "targets, all, tags, label, status and query go with uncited");
      const report = await markImplemented(
        found,
        {
          address: input.address,
          ...(input.code === undefined ? {} : { code: input.code.map((c) => ({ path: c.path, lines: [c.start_line, c.end_line] as [number, number], quote: c.quote })) }),
          ...(input.tests === undefined ? {} : { tests: input.tests }),
          ...(input.note === undefined ? {} : { note: input.note }),
        },
        { acting, yes: true, now: context.now, lock: writing(context, found).lock },
      );
      if (!report.ok) {
        throw new ToolError(report.problems.length > 0 ? "invalid-input" : report.write.filesSkipped.length > 0 ? "failed" : "refused", report.message ?? "nothing was recorded", {
          problems: report.problems.map((p) => ({ reference: p.reference, kind: p.kind, reason: p.reason })),
          ...(report.taken === null ? {} : { taken: report.taken }),
        });
      }
      return plain({
        ok: true,
        address: report.address,
        ...(report.taken === null ? {} : { taken: report.taken }),
        outcome: report.outcome,
        status: report.status,
        status_means: report.status === "test-named" ? "the code is cited and a named test exists; whether the test passes is not known" : "the code is cited; no test is named",
        code: report.code.map((c) => `${c.path}:${c.lines[0]}-${c.lines[1]}`),
        tests: report.tests.map((t) => `${t.path} "${t.name}"`),
        code_state: report.codeState?.committed ? `committed at ${report.codeState.commit}` : "in the working tree, not committed",
        ...(report.repaired.length > 0 ? { repaired: report.repaired } : {}),
        ...(report.ambiguous.length > 0 ? { ambiguous: report.ambiguous } : {}),
        ...(report.repairNote === null ? {} : { repair_note: report.repairNote }),
        // Nothing is kept between calls, so the calls `next` asks for need the project too.
        ...(report.slice_complete.length > 0 ? { slice_complete: report.slice_complete.map((s) => (context.selected.isDefault ? s : { ...s, next: `${s.next} Pass project: ${JSON.stringify(context.selected.id ?? context.selected.path)} in each of these calls.` })) } : {}),
        ...(report.slice_note === null ? {} : { slice_note: report.slice_note }),
      });
    },
  },
  {
    name: "answer_slice",
    title: "Answer for a finished slice",
    description:
      "Answers the two questions a plan's slice leaves open once all its rules are cited, as slice_complete in the result of mark_implemented asks them: whether the decisions made while building it, and what it changed in the domain model, were recorded or there were none. " +
      "Call it after recording them with record_decisions and record_domain; it records neither itself and does not check. Answer none only after looking. Until then list_plans and check_spec show the slice as unanswered, and nothing is refused meanwhile. " +
      "The answer is kept in .speckeeper/slice-answers.json, which is committed with the slice; the plan's file is not changed. Answering again replaces the answer. A slice with open rules can be answered too: notes says so. Refused only when there is no such plan or slice.",
    input: AnswerInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    call: async (input: z.infer<typeof AnswerInput>, context) => {
      const found = await project(context, true);
      const report = await answerSlice(found, input, { acting: { via: "agent", tool: "mcp.answer_slice", client: context.client ?? undefined }, now: context.now, lock: writing(context, found).lock });
      if (!report.ok) throw new ToolError("not-found", `${report.message}; list_plans shows the plans, and with plan the slices of one`);
      return plain({ ok: true, plan: report.plan, slice: report.slice, title: report.title, answer: report.answer, ...(report.replaced === null ? {} : { replaced: report.replaced }), ...(report.notes.length > 0 ? { notes: report.notes } : {}) });
    },
  },
];

const PROJECT = z
  .string()
  .min(1)
  .max(4096)
  .optional()
  .describe(
    "The project to act on: its id or exact name from list_projects, or its folder's absolute path. Default: the project the session's folder belongs to, or the one named with --project when the server was registered. " +
      "Nothing is remembered between calls, so to work on another project pass it in every call, the calls for further pages included.",
  );

const WHICH_READ = " Reads the default project, the one the session's folder is in or the one named with --project when the server was registered, unless project names another; list_projects shows them. in_project in the result says which one it was.";
const WHICH_WRITE =
  " Writes to the default project, the one the session's folder is in or the one named with --project when the server was registered, unless project names another; list_projects shows them. When you work with more than one project, always pass project explicitly here, and check in_project in the result.";

/**
 * Where the playbook is asked for when there is no default project: the
 * folder the session runs in, set up or not. The first thing an agent does in
 * a new project must not fail for want of a project.
 */
function startingPoint(launch: Launch): KnownProject | null {
  if (knownProjects(launch).default !== null || launch.cwd === undefined) return null;
  const path = realPath(launch.cwd);
  return { id: null, name: basename(path) || path, path, isDefault: true };
}

/** Adds the choice of project to a tool: the argument, the words about it, and the project's name in every result and error. */
function inProject(tool: ProjectTool): Tool {
  return {
    ...tool,
    description: tool.description + (tool.annotations.readOnlyHint ? WHICH_READ : WHICH_WRITE),
    input: tool.input.safeExtend({ project: PROJECT }),
    call: async ({ project: given, ...input }: { readonly project?: string }, context) => {
      const selected = (tool.name === PLAYBOOK_TOOL || tool.name === WORKFLOW_TOOL) && given === undefined ? (startingPoint(context.launch) ?? selectProject(given, context.launch)) : selectProject(given, context.launch);
      try {
        return { ...(await tool.call(input as never, { ...context, selected })), in_project: named(selected) };
      } catch (e) {
        const error = asToolError(e);
        // The text is all some clients show, so a project other than the default is named there too.
        const where = selected.isDefault ? "" : ` (in project ${selected.name}, ${selected.path})`;
        throw new ToolError(error.kind, error.message + where, { ...error.detail, in_project: named(selected) });
      }
    },
  };
}

const ProjectsInput = z.strictObject({
  check_citations: z.boolean().optional().describe("Also compare every citation with the code, so that stale requirements are counted as such. Default false: slower, as it reads every cited file of every project listed."),
  limit: z.int().min(1).max(50).optional().describe("How many projects to return at most. Default 20."),
  cursor: z.string().max(20).regex(/^\d+$/).optional().describe("The next_cursor of the previous page, to get the one after it."),
});

const WorkflowInput = z.strictObject({
  workflow: z.enum(WORKFLOWS).describe("plan: from a request to agreed rules and a written plan. build: from an approved plan to code, tests and a spec that is still true. read: how to read a specification for a task, from the domain model down to single rules."),
});

/** The same text for every project, set up or not. */
const GET_WORKFLOW: ProjectTool = {
  name: WORKFLOW_TOOL,
  title: "How to plan or build a change, or read the specification",
  description:
    "Use it when asked to plan a change to a project that uses SpecKeeper, or to build a plan from its plans/ folder, and your session does not have the skill spec-plan or spec-build; or, with read, before reading a specification for a task without the skill spec-read. " +
    "Returns the text of that skill, the same `speckeeper guide plan`, `speckeeper guide build` and `speckeeper guide read` print: which steps to take, which tool does each, how to give slices to subagents and what to check. Follow it as you would the skill. Read-only.",
  input: WorkflowInput,
  annotations: READ,
  call: async ({ workflow }: z.infer<typeof WorkflowInput>) => ({ workflow, skill: `spec-${workflow}`, text: workflowText(workflow) }),
};

const LIST_PROJECTS: Tool = {
  name: "list_projects",
  title: "List projects",
  description:
    "Lists the projects the other tools can work with: those the user tracks with SpecKeeper, and the default project, which is used when a call names none: the one the session's folder is in or the one named with --project when the server was registered. " +
    "Each has the id, name and path that the project argument of the other tools takes, a state (ok, not-set-up: readable but not writable, missing: the folder is gone, unreadable), and totals: rules by trust label and by implementation status, and open disputes. " +
    "Statuses are as recorded, so none shows as stale unless check_citations is true. " +
    "Read-only. add_project adds one; only the user removes one. Results are paged: when next_cursor is not null, call again with it.",
  input: ProjectsInput,
  annotations: READ,
  call: async (input: z.infer<typeof ProjectsInput>, context) => {
    const known = knownProjects(context.launch);
    const from = Number(input.cursor ?? "0");
    const check = input.check_citations === true;
    const page = await projectOverviews(known.projects.slice(from, from + (input.limit ?? 20)), { check });
    const next = from + page.length;
    return plain({
      default: known.default === null ? null : named(known.default),
      total: known.projects.length,
      returned: page.length,
      next_cursor: page.length > 0 && next < known.projects.length ? String(next) : null,
      citations_checked: check,
      projects: page.map((p) => ({
        id: p.id,
        name: p.name,
        path: p.path,
        default: p.isDefault,
        tracked: p.id !== null,
        state: p.state,
        ...(p.problem === null ? {} : { problem: p.problem }),
        config_id: p.configId,
        totals: p.totals === null ? null : { documents: p.totals.documents, rules: p.totals.rules, by_label: p.totals.byLabel, by_status: p.totals.byStatus, open_disputes: p.totals.openDisputes },
      })),
      ...(known.problem === null ? {} : { notes: [known.problem] }),
    });
  },
};

const AddProjectInput = z.strictObject({
  path: z.string().min(1).max(4096).optional().describe("The project's folder, as an absolute path. Default: the folder the session runs in."),
});

const ADD_PROJECT: Tool = {
  name: "add_project",
  title: "Add a project",
  description:
    "Sets a folder up as a SpecKeeper project and adds it to the list of tracked projects, so that it shows in the user's workspace and the other tools can name it. " +
    "Use it when the user asks you to work on the specification of a folder that list_projects does not show, such as a fresh copy of a repository made to try something. Without path it adds the one the session's folder is in. " +
    "Writes .speckeeper/project.toml and a line in .gitignore where they are missing and changes nothing else there; commits nothing. On a folder that is listed already it only adds what is missing. " +
    "A folder that is part of another project, a home folder or a missing one is refused. Afterwards pass the returned id as project to the other tools.",
  input: AddProjectInput,
  annotations: { ...WRITE, idempotentHint: true },
  call: async ({ path: given }: z.infer<typeof AddProjectInput>, context) => {
    if (context.launch.only) throw new ToolError("refused", "this server was started with --only: it serves the default project alone and adds none");
    const folder = given ?? knownProjects(context.launch).default?.path ?? context.launch.cwd;
    if (folder === undefined) throw new ToolError("invalid-input", "pass path: this server does not know which folder the session runs in");
    try {
      const { entry, added, created, filesWritten, warnings } = await trackFolder(folder);
      return plain({ project: { id: entry.id, name: entry.name, path: entry.path }, added, set_up: created, files_written: filesWritten, notes: warnings });
    } catch (e) {
      throw e instanceof CannotTrackError ? new ToolError("refused", e.message) : e;
    }
  },
};

/** The playbook's tool first: it is what an agent asked to document a project should see first. */
export const TOOLS: readonly Tool[] = [...AUTHORING_TOOLS.slice(0, 1).map(inProject), ...PROJECT_TOOLS.map(inProject), ...AUTHORING_TOOLS.slice(1).map(inProject), inProject(GET_WORKFLOW), LIST_PROJECTS, ADD_PROJECT];

/** A tool error out of whatever a tool threw. A held lock is one the agent can wait out. */
export function asToolError(e: unknown): ToolError {
  if (e instanceof ToolError) return e;
  if (e instanceof LockHeldError) {
    return new ToolError("locked", `${e.message}. Nothing was written. Wait for it to finish and call again.`, { holder_pid: e.pid });
  }
  if (e instanceof z.ZodError) return new ToolError("invalid-input", e.issues.map((i) => (i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; "));
  return new ToolError("failed", e instanceof Error ? e.message : String(e));
}
