/**
 * The tools with which an agent writes a project's specification: the
 * playbook, documents and their prose, requirements several at a time,
 * moves, decisions and open questions, the reconciliation of direct edits,
 * and the check. An agent may write spec Markdown with its own file tools;
 * these are for what a file edit cannot carry, which is the evidence beside
 * the file, and `adopt_edits` brings the two together again.
 *
 * Each description starts with when to use the tool. Every write is a run
 * named after its tool, with the client's name, and of origin `agent`.
 */
import { z } from "zod";
import {
  MAX_DETAIL_CHARS,
  MAX_ENTRIES,
  MAX_FIELD_CHARS,
  MAX_MOVED,
  MAX_REQUIREMENTS,
  MAX_SECTIONS,
  MAX_SECTION_CHARS,
  addRequirements,
  adoptEdits,
  checkProject,
  getDocument,
  listDecisions,
  listDocuments,
  moveRequirements,
  recordDecisions,
  removeDocument,
  writeDocument,
} from "../authoring/index.ts";
import { DOCUMENT_KINDS, LINK_RELS, MAX_TAG_KEY_CHARS, MAX_TAG_VALUE_CHARS, TAG_KEY_PATTERN } from "../documents/index.ts";
import { PLAYBOOK, PLAYBOOK_TOOL } from "../guide/index.ts";
import { MAX_EXAMPLES, MAX_NOTE_CHARS, MAX_QUOTE_CHARS, MAX_REFERENCES, MAX_TEXT_CHARS } from "../requirements/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { ToolError } from "./errors.ts";
import type { JsonObject } from "./protocol.ts";
import { DIRTY, READ, WRITE, address, dirtyMessage, path, plain, project, writing } from "./shared.ts";
import type { ProjectTool, ToolContext } from "./shared.ts";

const documentId = z.string().max(100).describe("A document ID such as app.search: lower case words joined by dots. app.search is the file specs/app/search.md.");
const text = (what: string) => z.string().max(MAX_TEXT_CHARS).describe(what);
const tagValues = z.record(z.string().max(MAX_TAG_KEY_CHARS).regex(TAG_KEY_PATTERN), z.array(z.string().min(1).max(MAX_TAG_VALUE_CHARS)).min(1).max(50));
const body = z.string().max(MAX_SECTION_CHARS);
const kind = z.enum(DOCUMENT_KINDS);

const KINDS = "product (what it is for and its boundaries), behavior (what a user or caller observes in one feature area), architecture (parts, flow, information kept), implementation (today's exact choices and values), decision (the decisions document, which record_decisions makes)";

const acting = (context: ToolContext, tool: string) => ({ via: "agent" as const, tool: `mcp.${tool}`, client: context.client ?? undefined });

/** A refusal with nothing written, in the words and kind an agent can act on. */
function refusal(message: string | null, write: WriteSummary, detail: JsonObject = {}): ToolError {
  const dirty = write.filesSkipped.some((f) => f.reason === "uncommitted-changes");
  return new ToolError(dirty ? "uncommitted-changes" : "refused", dirtyMessage(message ?? "nothing was written"), { written: false, ...detail });
}

const NoInput = z.strictObject({});

const GetDocumentInput = z.strictObject({ id: documentId });

const WriteDocumentInput = z.strictObject({
  id: documentId,
  kind: kind.optional().describe(`Only for a new document; default behavior. One of: ${KINDS}.`),
  title: z.string().max(200).optional().describe("Needed for a new document. For one that exists, its new title."),
  paths: z.array(path).max(MAX_REFERENCES).optional().describe("Globs naming the code the document covers, relative to the project root, such as src/search/** or app.py. Replaces the list. sync uses it to tell which code changes concern the document."),
  links: z
    .array(z.strictObject({ rel: z.enum(LINK_RELS).describe("depends_on: this document builds on the target. refines: it gives detail of the target. related_to: worth reading together."), target: documentId }))
    .max(MAX_REFERENCES)
    .optional()
    .describe("Links to other documents, which must exist. Replaces the list."),
  intent: body.optional().describe("The Intent section: what the document is about, in two or three sentences."),
  sections: z
    .array(
      z.strictObject({
        heading: z.string().max(120).describe("The section's heading without ##, such as Boundaries or Parts. Not Requirements, Examples or History: those hold rules and are written by add_requirements and move_requirements."),
        body: body.nullable().describe("The section's Markdown: paragraphs, tables, lists, fenced code, ### headings. No # or ## headings. It replaces the whole section. null takes the section out."),
      }),
    )
    .max(MAX_SECTIONS)
    .optional()
    .describe("Prose sections to write, each replacing the section of that heading or added at the end. Sections not named stay as they are."),
  subsections: z
    .array(
      z.strictObject({
        name: z.string().max(120).describe("The sub-section's heading under Requirements, without ###, such as Blast shapes. It must exist: a sub-section is created by add_requirements, with the first rule that names it."),
        description: z.string().max(10_000).describe("The description: one or two sentences of context that its rules share. No headings and no list items. It replaces the prose under the heading; an empty string takes it out."),
      }),
    )
    .max(MAX_SECTIONS)
    .optional()
    .describe("Descriptions of sub-sections of Requirements to set or change, by name. The rules under them stay as they are."),
  allow_dirty: DIRTY,
});

const RemoveDocumentInput = z.strictObject({ id: documentId, allow_dirty: DIRTY });

const code = z
  .array(
    z.strictObject({
      path: path.describe("The source file, relative to the project root."),
      start_line: z.int().min(1).describe("First line of the code that shows the behavior, counting from 1."),
      end_line: z.int().min(1).describe("Last line, inclusive."),
      quote: z.string().min(1).max(MAX_QUOTE_CHARS).describe("Text copied from inside those lines: the statement that shows the behavior. Exact, apart from indentation and line endings. One or two lines are enough."),
    }),
  )
  .max(MAX_REFERENCES);

const AddRequirementsInput = z.strictObject({
  document: documentId.describe("The document to add to. Create it first with write_document, which gives it its kind, title, paths and prose; when no document has this ID one is created with the title, kind and paths given here."),
  basis: z
    .enum(["code", "request"])
    .describe(
      "code: the requirements describe what the code does today. They are recorded observed (the code did this; nobody decided it), each must cite the code, and the citations are checked, so they show as implemented. " +
        "request: the user asked for them and they are not built yet. They are recorded confirmed and unimplemented, and cite nothing.",
    ),
  requirements: z
    .array(
      z.strictObject({
        text: text("The requirement: one sentence about one observable behavior, in the present tense, on one line."),
        examples: z.array(text("One concrete example on one line, with values: A request with speed 5 is generated at speed 2.0.")).min(1).max(MAX_EXAMPLES),
        prefix: z.string().max(100).optional().describe("A short upper-case word for the behavior, such as SPEED; the next free ID with it is allocated (SPEED-02). Rules about the same thing share a prefix. Default: taken from the document's name."),
        id: z.string().max(100).optional().describe("An exact ID such as SPEED-02, instead of a prefix. Refused when it is in use or was ever used."),
        code: code.optional().describe("For basis code, needed: where the code shows the behavior. Every reference is checked: the file exists, the lines are in it, the quote is inside them."),
        tests: z.array(z.strictObject({ path, name: z.string().min(1).max(500).describe("The test's name exactly as written in the file.") })).max(MAX_REFERENCES).optional().describe("Tests that cover it. Named, never run."),
        refines: address.optional().describe("For a rule that restates a general rule with today's exact values: the general rule's address. The two are then shown together."),
        subsection: z.string().max(120).optional().describe("The sub-section of Requirements the rule goes into, by its heading without ###, such as Blast shapes: the rule is put at the end of it. When the document has none of that name, the heading is added at the end of Requirements with the description and the rule under it. Left out, the rule goes after the last rule with its prefix."),
        description: z.string().max(10_000).optional().describe("Only with subsection, and used only when the sub-section is created by this rule: one or two sentences of context that its rules share. A sub-section that exists keeps its own; change that with write_document."),
        tags: tagValues.optional().describe('Tags by dimension, such as {"feature": ["search"]}.'),
        note: z.string().max(MAX_NOTE_CHARS).optional().describe("Anything worth keeping about this one, for the audit trail."),
      }),
    )
    .min(1)
    .max(MAX_REQUIREMENTS)
    .describe("The requirements, written in this order. About 15 a call keeps a mistake cheap."),
  title: z.string().max(200).optional().describe("Only when the document is created by this call: its title."),
  kind: kind.optional().describe("Only when the document is created by this call. Default behavior."),
  paths: z.array(path).max(MAX_REFERENCES).optional().describe("Only when the document is created by this call: globs naming the code it covers."),
  note: z.string().max(MAX_NOTE_CHARS).optional().describe("Why they are added, such as the user's request in a few words. Kept in the audit trail."),
  allow_dirty: DIRTY,
});

const MoveInput = z.strictObject({
  addresses: z.array(address).min(1).max(MAX_MOVED).describe("The rules to move, such as app.speech#SPEED-01. They may come from several documents."),
  to: documentId.describe("The document they go to. It must exist: create it with write_document."),
  allow_dirty: DIRTY,
});

const field = (what: string) => z.string().max(MAX_FIELD_CHARS).optional().describe(what);
const entryRules = z.array(address).max(20).optional().describe("Addresses of the rules it concerns. They must exist.");
const RecordInput = z.strictObject({
  decisions: z
    .array(
      z.strictObject({
        title: z.string().max(120).describe("What is decided, in a few words: Speech engines, Cheat sheet prompt, Setup and run. It identifies the entry: the same title updates it."),
        choice: field("The choice today, in one line: which engine, which text, which command."),
        why: field('Why this choice, in one line. "Not recorded" when neither code nor documentation says.'),
        depends_on: field("What depends on it: the behavior or parts that would change with it."),
        change_in: field("Where to change it: the file, section or setting a person would edit."),
        detail: z.string().max(MAX_DETAIL_CHARS).optional().describe("Markdown kept under the entry. For shipped content: the text itself in a fenced block when it is short, or a faithful summary and where the full text is when it is long. No #, ## or ### headings outside fenced code."),
        rules: entryRules,
        remove: z.boolean().optional().describe("Take the entry out."),
      }),
    )
    .max(MAX_ENTRIES)
    .optional()
    .describe("Decisions to add or update, by title. A new one needs choice, why, depends_on and change_in; for an update, fields left out keep what the entry has."),
  questions: z
    .array(
      z.strictObject({
        title: z.string().max(120).describe("A few words that name it: Late cancel."),
        question: field("What a person has to decide, as a question."),
        today: field("What the code does today."),
        rules: entryRules,
        remove: z.boolean().optional().describe("Take it out, once the user has decided."),
      }),
    )
    .max(MAX_ENTRIES)
    .optional()
    .describe("Open questions to add or update, by title: behavior that looks accidental, for a person to decide. A new one needs question and today."),
  document: documentId.optional().describe("Only when the project has no decisions document yet and the default ID does not suit: the ID to give it. Default: decisions beside the product document, such as app.decisions."),
  allow_dirty: DIRTY,
});

const AdoptInput = z.strictObject({
  carry: z
    .array(z.strictObject({ from: address.describe("The address the evidence is recorded under, as unreconciled named it."), to: address.describe("The rule it belongs to now.") }))
    .max(200)
    .optional()
    .describe("Only to settle what an earlier call listed as unreconciled: which rule each piece of evidence belongs to now."),
});

export const AUTHORING_TOOLS: readonly ProjectTool[] = [
  {
    name: PLAYBOOK_TOOL,
    title: "How to document a project",
    description:
      "Start here when asked to document, describe or specify a project or application with SpecKeeper, or to rework its specification. " +
      "Returns the playbook, which says which documents to write (product, one per feature area, architecture, implementation, decisions), at what level, how to cite the code and which tool does each step, and returns what the project has already: whether it is set up, its documents with their kinds and rule counts, and how many decisions and open questions are recorded. " +
      "Call it before you write anything, and follow it. Spec files are Markdown you may also edit directly, calling adopt_edits afterwards; never edit .speckeeper/ yourself. Read-only.",
    input: NoInput,
    annotations: READ,
    call: async (_input: z.infer<typeof NoInput>, context) => {
      const found = await project(context, false);
      const documents = found.configured ? await listDocuments(found) : [];
      const record = found.configured ? await listDecisions(found) : null;
      return plain({
        playbook: PLAYBOOK,
        project: {
          set_up: found.configured,
          root: found.projectRoot,
          spec_root: found.specRoot,
          documents: documents.map((d) => ({ id: d.id, kind: d.kind, title: d.title, path: d.path, rules: d.rules.confirmed + d.rules.observed + d.rules.disputed })),
          decisions: record?.decisions.length ?? 0,
          open_questions: record?.questions.length ?? 0,
        },
        next: !found.configured
          ? `This folder is not set up for SpecKeeper. Run \`speckeeper init\` in ${found.projectRoot} (a shell command), or ask the user to, then go on with step 2 of the playbook.`
          : documents.length === 0
            ? "The project has no specification yet. Go on with step 2 of the playbook: read the code, then write_document for each document."
            : "The project has a specification. Read it with list_documents and get_document, then extend and rearrange it as the playbook says; check_spec lists what the playbook expects and is missing.",
      });
    },
  },
  {
    name: "list_documents",
    title: "List the documents",
    description:
      "Use it to see how the specification is organized before adding to it or rearranging it. Lists every document with its ID, kind, title, file, the code paths it covers, its links, the headings of its sections and how many rules it has by label. Read-only.",
    input: NoInput,
    annotations: READ,
    call: async (_input: z.infer<typeof NoInput>, context) => {
      const documents = await listDocuments(await project(context, false));
      return plain({ count: documents.length, documents });
    },
  },
  {
    name: "get_document",
    title: "Read one document",
    description:
      "Use it to read a document in full before changing it: its front matter, each prose section with its Markdown, and its requirements with label, text and examples, and for a rule that refines another, or is refined, the other's address. " +
      "A rule under a sub-section heading of Requirements names it in subsection, and subsections lists each sub-section in file order with its description and the IDs of its rules. Read-only. For one requirement's citations and history use get_requirement.",
    input: GetDocumentInput,
    annotations: READ,
    call: async (input: z.infer<typeof GetDocumentInput>, context) => {
      const document = await getDocument(await project(context, false), input.id);
      if (document === null) throw new ToolError("not-found", `no document has the ID ${JSON.stringify(input.id)}; list_documents shows those there are`);
      return plain({ document });
    },
  },
  {
    name: "write_document",
    title: "Create a document or write its prose",
    description:
      "Use it to create a document of the specification, and to write or replace the prose of one: its Intent and any other section, such as Boundaries, Parts or Flow, as well as its title, the code paths it covers and its links. " +
      `Kinds: ${KINDS}. ` +
      "For a new document give kind and title, and its paths and links; then add its rules with add_requirements. For one that exists, give only what is to change: each section given replaces the section of that heading, and everything else in the file stays byte for byte. " +
      "With subsections it sets or changes the description under a sub-section heading of Requirements, and leaves the rules there as they are. " +
      "Apart from those descriptions it never writes Requirements, Examples or History, and never changes a rule. All or nothing: when a section or a description is refused, nothing is written. The call is recorded with this tool's name; nothing is committed.",
    input: WriteDocumentInput,
    annotations: { ...WRITE, idempotentHint: true },
    call: async (input: z.infer<typeof WriteDocumentInput>, context) => {
      const found = await project(context, true);
      const { allow_dirty: allowDirty, ...rest } = input;
      const report = await writeDocument(found, rest, { acting: acting(context, "write_document"), ...writing(context, found), allowDirty: allowDirty === true, yes: true, now: context.now });
      if (!report.ok) throw refusal(report.message, report.write);
      return plain({
        ok: true,
        document: report.id,
        path: report.path,
        created: report.created,
        changed: report.changed,
        ...(report.message === null ? {} : { notes: [report.message] }),
        ...(report.created ? { next: `Add its rules with add_requirements, document: ${JSON.stringify(report.id)}.` } : {}),
      });
    },
  },
  {
    name: "add_requirements",
    title: "Add several requirements",
    description:
      "Use it to add requirements to a document, several in one call: with basis code when documenting what existing code does, and with basis request for requirements the user asked for that are not built yet. " +
      "With basis code each requirement is recorded as observed, which says the code did this and not that anyone decided it; only a person confirms a rule. Each must cite the code (path, lines, an exact quote), every citation is checked, and the rule then shows as implemented. A rule that cites only a README or other documentation is accepted and flagged as resting on documentation. " +
      "With basis request each is recorded as confirmed and unimplemented, as add_requirement does. " +
      "Every requirement has at least one example. Requirements are checked one by one: those that hold are written, and the others come back in results with what is wrong, so send only those again; written says how many were written, and when it is 0 nothing was. " +
      "The call is recorded with this tool's name and origin agent; nothing is committed.",
    input: AddRequirementsInput,
    annotations: WRITE,
    call: async (input: z.infer<typeof AddRequirementsInput>, context) => {
      const found = await project(context, true);
      const { allow_dirty: allowDirty, requirements, ...rest } = input;
      const report = await addRequirements(
        found,
        {
          ...rest,
          requirements: requirements.map(({ code: cited, ...r }) => ({ ...r, ...(cited === undefined ? {} : { code: cited.map((c) => ({ path: c.path, lines: [c.start_line, c.end_line] as [number, number], quote: c.quote })) }) })),
        },
        { acting: acting(context, "add_requirements"), ...writing(context, found), allowDirty: allowDirty === true, yes: true, now: context.now },
      );
      const results = report.results.map((r) => ({ index: r.index, ok: r.ok, ...(r.address === null ? {} : { address: r.address }), ...(r.problems.length > 0 ? { problems: r.problems } : {}) }));
      const failed = results.filter((r) => !r.ok);
      if (report.written === 0) throw refusal(report.message ?? "nothing was written", report.write, { results: plain(results) as never });
      return plain({
        ok: report.ok,
        written: report.written,
        not_written: failed.length,
        summary: failed.length === 0 ? `All ${report.written} were written.` : `${report.written} of ${results.length} were written. ${failed.length} ${failed.length === 1 ? "was" : "were"} not: see results, correct ${failed.length === 1 ? "it" : "them"} and send only ${failed.length === 1 ? "that one" : "those"} again.`,
        document: report.documentId,
        path: report.path,
        document_created: report.documentCreated,
        label: report.label,
        status: report.basis === "code" ? "implemented" : "unimplemented",
        results,
        ...(report.notes.length > 0 ? { notes: report.notes } : {}),
      });
    },
  },
  {
    name: "move_requirements",
    title: "Move requirements to another document",
    description:
      "Use it to rearrange the specification: moves rules to another document with their text, label, examples, tags, citations and the rest of their evidence, so that nothing has to be written again or edited by hand. " +
      "A rule's address is its document and its ID, so it changes: app.speech#SPEED-01 moved to app.implementation becomes app.implementation#SPEED-01, or the next free ID with that prefix when the target has used that one. The result lists every old and new address, the run records them, and refines links that named a moved rule follow it. " +
      "Text that names an old address, in prose or in a decision, is not changed: the result lists where. " +
      "All or nothing: refused when a rule is unknown, archived, disputed or already there, or when a file cannot be written. Empty the source this way before remove_document.",
    input: MoveInput,
    annotations: WRITE,
    call: async (input: z.infer<typeof MoveInput>, context) => {
      const found = await project(context, true);
      const { allow_dirty: allowDirty, ...rest } = input;
      const report = await moveRequirements(found, rest, { acting: acting(context, "move_requirements"), ...writing(context, found), allowDirty: allowDirty === true, yes: true, now: context.now });
      if (!report.ok) throw refusal(report.message, report.write, { moved: plain(report.moved) as never, problems: plain(report.problems) as never });
      return plain({ ok: true, moved: report.moved, ...(report.notes.length > 0 ? { notes: report.notes } : {}) });
    },
  },
  {
    name: "remove_document",
    title: "Remove an empty document",
    description:
      "Use it after move_requirements has emptied a document that is no longer wanted: deletes the spec file and the evidence of its rules. " +
      "Refused while the document has a rule in force, and while another document links to it (take the link out with write_document first). Its archived rules, if any, go with it. Recorded with this tool's name; Git or the run's diff brings it back.",
    input: RemoveDocumentInput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    call: async (input: z.infer<typeof RemoveDocumentInput>, context) => {
      const found = await project(context, true);
      const report = await removeDocument(found, { id: input.id }, { acting: acting(context, "remove_document"), ...writing(context, found), allowDirty: input.allow_dirty === true, yes: true, now: context.now });
      if (!report.ok) throw refusal(report.message, report.write);
      return { ok: true, removed: report.id, path: report.path };
    },
  },
  {
    name: "list_decisions",
    title: "List decisions and open questions",
    description:
      "Use it to find the choices that shape the product and the questions nobody has decided: lists every recorded decision (what was chosen, why, what depends on it, where to change it, and any shipped text kept with it) and every open question (what is to be decided, what happens today, the rules it concerns). " +
      "They live in one place per project, its document of kind decision. Read-only.",
    input: NoInput,
    annotations: READ,
    call: async (_input: z.infer<typeof NoInput>, context) => {
      const record = await listDecisions(await project(context, false));
      return plain({
        document: record.document,
        path: record.path,
        decisions: record.decisions.map((d) => ({ title: d.title, choice: d.choice, why: d.why, depends_on: d.depends_on, change_in: d.change_in, ...(d.detail === "" ? {} : { detail: d.detail }), ...(d.rules.length > 0 ? { rules: d.rules } : {}) })),
        open_questions: record.questions.map((q) => ({ title: q.title, question: q.question, today: q.today, ...(q.rules.length > 0 ? { rules: q.rules } : {}) })),
        ...(record.notes.length > 0 ? { notes: record.notes } : {}),
      });
    },
  },
  {
    name: "record_decisions",
    title: "Record decisions and open questions",
    description:
      "Use it to record the few choices that shape the product, one entry each, and behavior that looks accidental as open questions. " +
      "A decision is something a rebuilder would otherwise have to rediscover or would be wrong to change casually: which engines or models and why, shipped content such as a prompt or template, setup and run, platform assumptions. Not a rule per detail. " +
      "An open question is behavior a person has to decide on; it names the rule that records what happens today, and is not presented as intended. " +
      "Entries are found by title: the same title updates the entry, remove takes it out. They go into the project's one decisions document, which is created on first use. All or nothing: when an entry is refused, nothing is written and each says why.",
    input: RecordInput,
    annotations: { ...WRITE, idempotentHint: true },
    call: async (input: z.infer<typeof RecordInput>, context) => {
      const found = await project(context, true);
      const { allow_dirty: allowDirty, ...rest } = input;
      const report = await recordDecisions(found, rest, { acting: acting(context, "record_decisions"), ...writing(context, found), allowDirty: allowDirty === true, yes: true, now: context.now });
      const results = plain(report.results.map((r) => ({ kind: r.kind, title: r.title, outcome: r.outcome, ...(r.message === null ? {} : { message: r.message }) })));
      if (!report.ok) throw refusal(report.message, report.write, { results: results as never });
      return plain({ ok: true, document: report.document, path: report.path, document_created: report.documentCreated, results, ...(report.message === null ? {} : { notes: [report.message] }) });
    },
  },
  {
    name: "adopt_edits",
    title: "Adopt direct edits of spec files",
    description:
      "Use it after you, or the user, edited spec Markdown directly with ordinary file tools: it reconciles the files with the evidence beside them and records the edits as one run in your name. " +
      "It validates; reports what changed outside a run (documents new, edited or gone; rules new, reworded, moved or gone); gives rules written with a bare tag such as [SPEED] their IDs; carries the citations of a rule that was moved to another document or given another ID, when exactly one rule has the text they were recorded for; records new and reworded rules as entered by an agent; and drops the evidence of rules that are gone. " +
      "It never guesses: evidence that could belong to several rules, or to a rule that was moved and reworded at once, is left as it is and listed under unreconciled with the candidates. Settle those by calling again with carry. " +
      "A confirmed rule you reworded is not implemented any more: it is listed under worklist.changed and keeps the citations of the wording before as what it replaced; cite the code again with mark_implemented once it does what the rule now says. An observed rule that is reworded and left observed keeps its citations. A confirmed rule you deleted whose cited code is still there is listed under worklist.to_remove. " +
      "Every rule whose label was changed in a file is listed under rules.relabeled. You cannot confirm a rule or settle a dispute this way: when an edit took {observed} or {disputed} off a rule, the whole call is refused, nothing is adopted and no file is changed, and the rules are listed under refused. Put the marker back and call again, or ask the user to confirm (`speckeeper confirm <address>`), to settle the dispute (`speckeeper resolve <address>`) or to run `speckeeper adopt` themselves. " +
      "A confirmed rule that has no evidence and is unchanged since the last commit or run is a person's own and is not recorded as yours. " +
      "Rules listed under uncited are observed and cite no code: cite it with mark_implemented. Never edit .speckeeper/evidence/ yourself. With nothing to adopt it writes nothing.",
    input: AdoptInput,
    annotations: { ...WRITE, idempotentHint: true },
    call: async (input: z.infer<typeof AdoptInput>, context) => {
      const found = await project(context, true);
      const report = await adoptEdits(found, input, { acting: acting(context, "adopt_edits"), lock: writing(context, found).lock, now: context.now });
      return plain({
        ok: report.ok,
        clean: report.clean,
        documents: report.documents,
        rules: report.rules,
        ...(report.refused.length > 0 ? { refused: report.refused } : {}),
        unreconciled: report.unreconciled,
        ...(report.uncited.length > 0 ? { uncited: report.uncited } : {}),
        // What the edits put on the work list: reworded decisions, and deleted ones whose code is still there (PLAN-02, PLAN-03).
        ...(report.worklist.changed.length + report.worklist.toRemove.length > 0 ? { worklist: { changed: report.worklist.changed, to_remove: report.worklist.toRemove } } : {}),
        ...(report.errors.length > 0 ? { errors: report.errors } : {}),
        ...(report.message === null ? {} : { message: report.message }),
        ...(report.runId === null ? {} : { run: report.runId }),
      });
    },
  },
  {
    name: "check_spec",
    title: "Check the specification",
    description:
      "Use it after writing, and before saying the work is done: returns what `speckeeper check` reports (errors and notes by file and line), and beside it advice: what the playbook expects of a documented project and is missing. " +
      "Advice covers rules without an example, observed rules that cite nothing or only documentation, documents that name no code paths, product and behavior documents that name files or functions, no product document, no decisions recorded, and names of rules that do not exist. " +
      "ok is false only for errors. Advice is for you to act on or to tell the user about; it is never an error. Read-only.",
    input: NoInput,
    annotations: READ,
    call: async (_input: z.infer<typeof NoInput>, context) => {
      const found = await project(context, false);
      const report = await checkProject(found);
      return plain({ ok: report.ok, counts: report.counts, diagnostics: report.diagnostics, advice: report.advice });
    },
  },
];
