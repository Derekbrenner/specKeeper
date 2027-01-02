/**
 * The tools with which an agent writes a project's specification: the
 * playbook, documents and their prose, requirements several at a time,
 * moves, decisions and open questions, the domain model, the reconciliation
 * of direct edits, and the check. An agent may write spec Markdown with its own file tools;
 * these are for what a file edit cannot carry, which is the evidence beside
 * the file, and `adopt_edits` brings the two together again.
 *
 * Each description starts with when to use the tool. Every write is a run
 * named after its tool, with the client's name, and of origin `agent`.
 */
import { z } from "zod";
import {
  MAX_DETAIL_CHARS,
  MAX_DOMAIN_ENTRIES,
  MAX_ENTRIES,
  MAX_FIELD_CHARS,
  MAX_MOVED,
  MAX_REQUIREMENTS,
  MAX_SECTIONS,
  MAX_SECTION_CHARS,
  MAX_WORLD_DEPTH,
  WORLD_RULES,
  addRequirements,
  adoptEdits,
  checkImpact,
  checkProject,
  getDocument,
  inspectConcept,
  listDecisions,
  listDocuments,
  listDomain,
  loadWorld,
  moveRequirements,
  recordDecisions,
  recordDomain,
  removeDocument,
  writeDocument,
} from "../authoring/index.ts";
import type { ConceptInspection, DomainCitations, DomainOutline, DomainRule, ImpactReport, ImpactRule, MentioningRule, TouchingTransition } from "../authoring/index.ts";
import { DOMAIN_DETAILS, loadContext } from "../context/index.ts";
import type { ActorFields, ConceptFields, ContextDomain, ContextRule, TransitionFields } from "../context/index.ts";
import { CARDINALITIES, CONCEPT_KINDS, DOCUMENT_KINDS, LINK_RELS, MAX_TAG_KEY_CHARS, MAX_TAG_VALUE_CHARS, TAG_KEY_PATTERN } from "../documents/index.ts";
import { PLAYBOOK, PLAYBOOK_TOOL } from "../guide/index.ts";
import { MODEL_GUIDE } from "../model/prompts.ts";
import { MAX_EXAMPLES, MAX_NOTE_CHARS, MAX_QUOTE_CHARS, MAX_REFERENCES, MAX_TEXT_CHARS } from "../requirements/index.ts";
import type { CitedCode } from "../requirements/index.ts";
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

const KINDS = "product (what it is for and its boundaries), domain (the one document whose Model names the concepts, actors and transitions the rules are about, which record_domain makes), behavior (what a user or caller observes in one feature area), architecture (parts, flow, information kept), implementation (today's exact choices and values), decision (the decisions document, which record_decisions makes)";

const acting = (context: ToolContext, tool: string) => ({ via: "agent" as const, tool: `mcp.${tool}`, client: context.client ?? undefined });

/** A refusal with nothing written, in the words and kind an agent can act on. */
function refusal(message: string | null, write: WriteSummary, detail: JsonObject = {}): ToolError {
  const dirty = write.filesSkipped.some((f) => f.reason === "uncommitted-changes");
  return new ToolError(dirty ? "uncommitted-changes" : "refused", dirtyMessage(message ?? "nothing was written"), { written: false, ...detail });
}

const NoInput = z.strictObject({});
/** What a reading of the domain model gives beyond its lean entries (ONT-05). The same on list_domain and get_context. */
export const domainDetail = z
  .array(z.enum(DOMAIN_DETAILS))
  .max(DOMAIN_DETAILS.length)
  .optional()
  .describe('What to add to the lean entries, such as ["rules"]. code: the code each concept and transition cites and a transition\'s check. rules: the rules the entries point to, with their text, each once. mentions: for each concept and actor the addresses of the rules that name it. Default: none of it.');
const ListDomainInput = z.strictObject({ detail: domainDetail });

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
        refines: address.optional().describe("For a rule that restates a general rule with today's exact values: the general rule's address, or its ID alone when one rule in force has it. The two are then shown together."),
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
  addresses: z.array(address).min(1).max(MAX_MOVED).describe("The rules to move, such as app.speech#SPEED-01, or by an ID only one rule in force has. They may come from several documents."),
  to: documentId.describe("The document they go to. It must exist: create it with write_document."),
  allow_dirty: DIRTY,
});

const field = (what: string) => z.string().max(MAX_FIELD_CHARS).optional().describe(what);
const entryRules = z.array(address).max(20).optional().describe("Addresses of the rules it concerns, or IDs only one rule in force has. They must exist.");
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

// The domain model. Each field is checked in full by `recordDomain`; here it is described and bounded.
const slug = z.string().max(100);
const term = z.string().max(200);
const terms = z.array(term).max(100);
const axes = z.record(z.string().max(100), terms.nullable());
const pointers = z.array(address).max(100);
const KEEP = "A field left out keeps what the entry has; null or an empty list takes it out.";

const DomainInput = z.strictObject({
  concepts: z
    .array(
      z.strictObject({
        slug: slug.describe("The key the entry is found by and other entries name it by, such as trust-label: lower case letters, digits, - and _. A slug the model does not have yet adds the concept."),
        kind: z.enum(CONCEPT_KINDS).optional().describe("Needed for a new concept. entity: it has an identity and a life of its own. value: it is told apart only by what it holds."),
        name: term.nullable().optional().describe("The one name rule text uses for it, such as Requirement. Default: the slug."),
        aliases: terms.nullable().optional().describe("Other words the code or people use for it. A rule that writes one gets the advice alias-in-rule."),
        identity: z.string().max(MAX_FIELD_CHARS).nullable().optional().describe("What tells one instance from another, in words."),
        state: axes.nullable().optional().describe('Stored state by axis, such as {"label": ["observed", "confirmed", "disputed"]}: what is kept and changes only through a transition. The first value is the one an instance starts in. Each axis given replaces that axis; null for an axis takes it out; axes not named stay.'),
        derived: axes.nullable().optional().describe('Properties worked out from other data and never stored, such as {"status": ["unimplemented", "implemented"]}. Merged by name like state.'),
        relations: z
          .record(z.string().max(100), z.strictObject({ to: slug.describe("The other concept's slug."), cardinality: z.enum(CARDINALITIES).optional().describe("one (the default) or many."), summary: z.string().max(MAX_FIELD_CHARS).optional() }).nullable())
          .nullable()
          .optional()
          .describe('Relations to other concepts by name, such as {"document": {"to": "document", "cardinality": "one"}}. Merged by name like state.'),
        invariants: pointers.nullable().optional().describe("Addresses of the rules that always hold for it, such as app.product#TRUST-02, or IDs only one rule in force has. A pointer only: each rule stays in the document that owns it and must be in force. Replaces the list."),
        summary: z.string().max(MAX_FIELD_CHARS).nullable().optional().describe("One sentence on what it is."),
        sources: code.nullable().optional().describe("The code that defines it, usually its type or schema. Checked like a rule's citations and kept beside the file as evidence, not in the YAML. Replaces what was cited; null clears it."),
        rename: slug.optional().describe("A new slug. Relations, transitions and cited code that name the old one follow."),
        remove: z.boolean().optional().describe("Take the concept out. Refused while another entry still names it."),
      }),
    )
    .max(MAX_DOMAIN_ENTRIES)
    .optional()
    .describe(`Concepts to add or change, by slug. ${KEEP}`),
  actors: z
    .array(
      z.strictObject({
        slug: slug.describe("The key transitions name the actor by, such as agent."),
        name: term.nullable().optional().describe("The name rule text uses, such as Agent. Default: the slug."),
        aliases: terms.nullable().optional().describe("Other words used for the actor."),
        summary: z.string().max(MAX_FIELD_CHARS).nullable().optional().describe("One sentence on who or what it is."),
        rename: slug.optional().describe("A new slug; transitions that name the old one follow."),
        remove: z.boolean().optional().describe("Take the actor out."),
      }),
    )
    .max(MAX_DOMAIN_ENTRIES)
    .optional()
    .describe(`Actors to add or change, by slug: who or what causes transitions, such as a user, an agent or a scheduled job. ${KEEP}`),
  transitions: z
    .array(
      z.strictObject({
        slug: slug.describe("The key of the transition, usually its verb: confirm, move, expire."),
        concept: slug.optional().describe("Needed for a new transition: the slug of the concept that changes."),
        axis: z.string().max(100).nullable().optional().describe("The state axis of that concept it moves along, such as label. Left out for a transition that changes no stored state."),
        from: z.union([term, terms.min(1)]).nullable().optional().describe("The value or values it starts from, each declared on the axis. None for a transition that creates the instance."),
        to: term.nullable().optional().describe("The value it ends in, declared on the axis."),
        actors: z.array(slug).max(100).nullable().optional().describe("Slugs of whoever the governing rule names as the doer: actors, and concepts that themselves act. Replaces the list."),
        touches: z.array(slug).max(100).nullable().optional().describe("Slugs of other concepts it reads or changes. Replaces the list."),
        rules: pointers.nullable().optional().describe("Addresses of the rules that govern it, in the documents that own them, such as app.authoring#MOVE-01, or IDs only one rule in force has. Replaces the list."),
        check: term.nullable().optional().describe("The name of the function or check in the code that guards it."),
        summary: z.string().max(MAX_FIELD_CHARS).nullable().optional().describe("One sentence on what happens."),
        sources: code.nullable().optional().describe("The code that carries it out, checked and kept like a concept's sources."),
        rename: slug.optional().describe("A new slug for the transition."),
        remove: z.boolean().optional().describe("Take the transition out."),
      }),
    )
    .max(MAX_DOMAIN_ENTRIES)
    .optional()
    .describe(`Transitions to add or change, by slug: what moves a concept from one stored state to another, who can cause it and which rules govern it. ${KEEP}`),
  document: documentId.optional().describe("Only when the project has no domain document yet: the ID to give it, such as app.domain. Default: domain beside the product document; give it when no other document exists yet, as the default is then plain domain."),
  allow_dirty: DIRTY,
});

const InspectInput = z.strictObject({ name: term.min(1).describe("The concept or actor: its slug, its name or one of its aliases, in any case, such as local_id, LocalId or rule.") });

const WorldInput = z.strictObject({
  focus: z.array(term.min(1)).max(50).optional().describe("The concepts and actors to give in full, each by slug, name or alias, such as bomb. Leave out for an outline of the whole model."),
  depth: z.int().min(0).max(MAX_WORLD_DEPTH).optional().describe("How many relations or transitions away from the focus an entry may be and still be outlined. 0 gives the focus alone. Default 1. Without focus it has no effect."),
  rules: z.enum(WORLD_RULES).optional().describe("text: also give the text of the rules that outlined entries point to. addresses: no rule text at all. Default: text for the focus, addresses elsewhere."),
  limit: z.int().min(1).optional().describe("About how many tokens the text may have at most, such as 1500. Default: no limit."),
});

const ImpactInput = z.strictObject({
  concepts: z.array(term.min(1)).max(50).optional().describe("The concepts the change is about, each by slug, name or alias."),
  actors: z.array(term.min(1)).max(50).optional().describe("The actors the change is about, each by slug, name or alias."),
});

/** A cited place and whether it is still there, as the lists of requirements write it. */
const codeAt = (c: CitedCode): string => `${c.path}:${c.lines[0]}-${c.lines[1]}${c.state === "moved" ? ` (now ${c.now![0]}-${c.now![1]})` : c.state === "missing" ? " (gone)" : ""}`;

/** Without what is empty: a model is mostly optional fields. */
function lean(fields: Record<string, unknown>): JsonObject {
  return plain(Object.fromEntries(Object.entries(fields).filter(([, v]) => !(v === null || v === undefined || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0)))));
}

const cited = (c: Partial<DomainCitations>): Record<string, unknown> => ({ code: (c.sources ?? []).map(codeAt), ...(c.stale ? { code_stale: true } : {}) });
const conceptOut = (c: ConceptFields, more: Record<string, unknown> = {}): JsonObject =>
  lean({ slug: c.slug, name: c.name, kind: c.kind, aliases: c.aliases, identity: c.identity, state: c.state, derived: c.derived, relations: Object.fromEntries(Object.entries(c.relations).map(([name, r]) => [name, lean(r)])), invariants: c.invariants, summary: c.summary, ...more });
const actorOut = (a: ActorFields, more: Record<string, unknown> = {}): JsonObject => lean({ slug: a.slug, name: a.name, aliases: a.aliases, summary: a.summary, ...more });
const transitionOut = (t: TransitionFields, more: Record<string, unknown> = {}): JsonObject =>
  lean({ slug: t.slug, concept: t.concept, axis: t.axis, from: t.from, to: t.to, actors: t.actors, touches: t.touches, rules: t.rules, check: t.check, summary: t.summary, ...more });
const touchingOut = (t: TouchingTransition): JsonObject => transitionOut(t, { ...cited(t), roles: t.roles });

/** A rule the model points to, from the document that owns it. */
const pointedOut = (r: DomainRule): JsonObject =>
  r.state === "missing"
    ? { address: r.address, state: r.state, referenced_by: [...r.referencedBy] }
    : lean({ address: r.address, state: r.state, ...(r.state === "superseded" ? { in_force: r.inForce } : {}), label: r.label, status: r.status, text: r.text, path: r.path, line: r.line, referenced_by: r.referencedBy });

const tiedOut = (r: ImpactRule | MentioningRule): JsonObject =>
  lean({ address: r.address, label: r.label, status: r.status, text: r.text, path: r.path, line: r.line, ...("via" in r ? { via: r.via, code_does_instead: r.codeDoesInstead } : { as: r.as }) });

/**
 * The rules of an impact report, each in full once: those the concepts name
 * as invariants, then those that govern the transitions, then those only
 * tied by a mention. The lists beside it name them by address.
 */
function impactRules(report: ImpactReport): { rules: JsonObject[]; invariants: string[]; disputes: string[]; unimplemented: string[] } {
  const open = new Map([...report.disputes, ...report.unimplemented].map((r) => [r.address, r]));
  const rules = new Map<string, JsonObject>();
  for (const r of [...report.invariants, ...report.rules]) {
    const key = r.inForce ?? r.address;
    const had = rules.get(key);
    if (had) {
      had.referenced_by = [...new Set([...(had.referenced_by as string[]), ...r.referencedBy])];
      continue;
    }
    const tied = open.get(key);
    rules.set(key, { ...pointedOut(r), ...(tied ? lean({ via: tied.via, code_does_instead: tied.codeDoesInstead }) : {}) });
  }
  for (const [address, r] of open) if (!rules.has(address)) rules.set(address, tiedOut(r));
  return {
    rules: [...rules.values()],
    invariants: report.invariants.map((r) => r.address),
    disputes: report.disputes.map((r) => r.address),
    unimplemented: report.unimplemented.map((r) => r.address),
  };
}

/**
 * The rules of an inspection, each in full once: those the entry names as
 * invariants, then those that govern its transitions, then those that only
 * mention it. The lists beside it name them by address.
 */
function inspectionRules(found: ConceptInspection): JsonObject[] {
  const rules = new Map<string, JsonObject>();
  for (const r of [...found.invariants, ...found.rules]) {
    const key = r.inForce ?? r.address;
    const had = rules.get(key);
    if (had) had.referenced_by = [...new Set([...(had.referenced_by as string[]), ...r.referencedBy])];
    else rules.set(key, pointedOut(r));
  }
  for (const m of found.mentions) if (!rules.has(m.address)) rules.set(m.address, lean({ address: m.address, label: m.label, status: m.status, text: m.text, path: m.path, line: m.line }));
  return [...rules.values()];
}

/** A rule as `get_context` gives it. */
export const contextRule = (r: ContextRule): JsonObject =>
  plain({
    address: r.address,
    label: r.label,
    standing: r.standing,
    status: r.status,
    text: r.text,
    examples: r.examples,
    ...(Object.keys(r.tags).length > 0 ? { tags: r.tags } : {}),
    ...(r.sources.length > 0 ? { code: r.sources.map((s) => `${s.path}:${s.lines[0]}-${s.lines[1]}`) } : {}),
    ...(r.tests.length > 0 ? { tests: r.tests.map((t) => `${t.path} "${t.name}"`) } : {}),
    ...(r.dispute ? { code_does_instead: r.dispute.after } : {}),
  });

/**
 * A lean entry of the model as a tool gives it (ONT-05): the fields it has,
 * another entry only by its slug and a rule only by its address, and with
 * detail `code` the cited places as `path:lines`.
 */
function entryOut(entry: { readonly slug: string; readonly sources?: readonly { readonly path: string; readonly lines: readonly [number, number] }[]; readonly stale?: true; readonly touchedBy?: readonly string[] }): JsonObject {
  const { sources, stale, touchedBy, ...fields } = entry;
  return plain({
    ...fields,
    ...(sources ? { code: sources.map((s) => ("state" in s ? codeAt(s as CitedCode) : `${s.path}:${s.lines[0]}-${s.lines[1]}`)) } : {}),
    ...(stale ? { code_stale: true } : {}),
    ...(touchedBy ? { touched_by: touchedBy } : {}),
  });
}

/** The model as `list_domain` gives it: lean, with what `detail` asked for (ONT-05). */
export function domainOutline(listing: DomainOutline): JsonObject {
  return plain({
    document: listing.document,
    path: listing.path,
    readable: listing.readable,
    concepts: listing.concepts.map(entryOut),
    actors: listing.actors.map(entryOut),
    transitions: listing.transitions.map(entryOut),
    ...(listing.invariants ? { invariants: listing.invariants.map(pointedOut) } : {}),
    ...(listing.diagnostics.length > 0 ? { diagnostics: listing.diagnostics } : {}),
    ...(listing.notes.length > 0 ? { notes: listing.notes } : {}),
  });
}

/** The part of the domain model a request touches, as `get_context` and `get_document` give it (ONT-01): lean, with what `detail` asked for (ONT-05). */
export function contextDomain(domain: ContextDomain): JsonObject {
  return {
    document: domain.document,
    path: domain.path,
    concepts: domain.concepts.map(entryOut),
    actors: domain.actors.map(entryOut),
    transitions: domain.transitions.map(entryOut),
    // A rule that is among the documents' rules of the same answer is given there, and here by its address.
    ...(domain.invariants ? { invariants: domain.invariants.map((r) => ({ ...(r.rule ? contextRule(r.rule) : { address: r.address, listed_under: "documents" }), path: r.path, referenced_by: [...r.referencedBy] })) } : {}),
  };
}

export const AUTHORING_TOOLS: readonly ProjectTool[] = [
  {
    name: PLAYBOOK_TOOL,
    title: "How to document a project",
    description:
      "Start here when asked to document, describe or specify a project or application with SpecKeeper, or to rework its specification. " +
      "Returns the playbook, which says which documents to write (product, the domain model, one per feature area, architecture, implementation, decisions), at what level, how to cite the code and which tool does each step, and returns what the project has already: whether it is set up, its documents with their kinds and rule counts, and how many decisions and open questions are recorded. " +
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
          ? `This folder is not set up for SpecKeeper. Call add_project with the path ${found.projectRoot}, or run \`speckeeper init\` there (a shell command), then go on with step 2 of the playbook.`
          : documents.length === 0
            ? "The project has no specification yet. Go on with step 2 of the playbook: read the code, record the domain model with record_domain, then write_document for each document."
            : "The project has a specification. Read it with list_documents, get_document and list_domain, then extend and rearrange it as the playbook says, keeping the domain model current with record_domain; check_spec lists what the playbook expects and is missing.",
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
      "A rule under a sub-section heading of Requirements names it in subsection, and subsections lists each sub-section in file order with its description and the IDs of its rules. " +
      "For the document of kind domain, model holds its parsed Model: every concept, actor and transition, lean, with the addresses of the rules they point to. For any other document, domain holds the concepts, actors and transitions its rules name or are pointed to by, as get_context gives them by default. Read-only. For one requirement's citations and history use get_requirement.",
    input: GetDocumentInput,
    annotations: READ,
    call: async (input: z.infer<typeof GetDocumentInput>, context) => {
      const found = await project(context, false);
      const document = await getDocument(found, input.id);
      if (document === null) throw new ToolError("not-found", `no document has the ID ${JSON.stringify(input.id)}; list_documents shows those there are`);
      // The spec file itself as the path: its own rules, and for the domain document the whole model (ONT-01).
      const { domain } = await loadContext(found, { paths: [{ path: document.path, tree: false }], text: null });
      return plain({ document: { ...document, ...(domain === null ? {} : { [domain.document === document.id ? "model" : "domain"]: contextDomain(domain) }) } });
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
    name: "load_world",
    title: "Load the domain model into context",
    description:
      "Use it to read the project's domain model, or the part a task touches, into your context: start here, before planning, writing rules or changing code. Returns compact Markdown in text, a fraction of the size of list_domain. " +
      "With no argument: an outline of every concept (its states, relations and the addresses of its invariants), actor and transition. " +
      "With focus: the named concepts and actors in full, with the transitions on them, the code cited and the text of the rules they point to, each with its label and status; everything within depth relations or transitions of them in outline; and the names of what was left out, so that you can load that next. " +
      "With limit the text is shortened to about that many tokens, the entries farthest from the focus first, and shortened names what says less. tokens is an estimate. " +
      "Use inspect_concept for everything about one entry, every rule that mentions it included, check_impact before changing code, and list_domain only when you need the structured data. " +
      "An unknown name is answered with the names there are. Read-only; no model is called.",
    input: WorldInput,
    annotations: READ,
    call: async (input: z.infer<typeof WorldInput>, context) => {
      const world = await loadWorld(await project(context, false), input);
      if (!world.ok) throw new ToolError("not-found", world.message ?? "there is no domain model to load");
      return plain({
        text: world.text,
        tokens: world.tokens,
        ...(world.message === null ? {} : { message: world.message }),
        focus: world.focus,
        shown: world.shown,
        omitted: world.omitted,
        omitted_transitions: world.omittedTransitions,
        shortened: world.shortened,
      });
    },
  },
  {
    name: "list_domain",
    title: "Read the domain model",
    description:
      "Use it when you need the domain model as structured data: returns the whole Model of the project's document of kind domain, lean by default, in no more characters than that document has. To read the model into context call load_world, which gives the same words in a fraction of the size. " +
      "concepts: each with slug, name (the canonical word for rule text), kind (entity or value), aliases, state (stored values by axis, the first being the starting one), derived (properties worked out, never stored), relations (to is the other concept's slug; cardinality is given only when many), invariants (rule addresses) and a one-line summary. " +
      "actors: who or what causes transitions. transitions: each with the concept it changes, axis, from, to, actors (slugs of actors and of concepts that themselves act), touches, rules (rule addresses) and a one-line summary. A field an entry does not have is left out. " +
      "Another entry is only ever named by its slug and a rule by its address: nothing is nested. code_stale marks an entry whose cited code is gone, to renew with record_domain. " +
      'Ask for more with detail, such as detail: ["code", "rules"]. code adds the places each entry cites, compared with the files now, (gone) marking one to renew, and a transition\'s check. ' +
      "rules adds invariants: every rule a concept names under invariants or a transition under rules, once each, with its address, label, status, text and file, read from the document that owns it; state is in-force, superseded (in_force names the rule to point to instead) or missing. " +
      "mentions adds to each concept and actor the addresses of the rules in force that name it. For everything about one entry use inspect_concept. " +
      "diagnostics is what the check says about the model, by line. With no domain document everything is empty and notes says so. Read-only; no model is called.",
    input: ListDomainInput,
    annotations: READ,
    call: async (input: z.infer<typeof ListDomainInput>, context) => domainOutline(await listDomain(await project(context, false), input.detail === undefined ? {} : { detail: input.detail })),
  },
  {
    name: "record_domain",
    title: "Record concepts, actors and transitions",
    description:
      "Use it to establish and keep up the domain model: right after reading the code when documenting, and whenever a change adds or alters a concept, its state, an actor or a transition. " +
      "It creates, updates, renames and removes entries in the Model YAML of the project's one document of kind domain, which is created on first use as domain beside the product document, such as app.domain; while the project has no document yet, name it with document. " +
      "A concept is a thing the rules are about: kind entity or value, the canonical name rules use, aliases, state for what is stored (values by axis, the starting value first), derived for what is worked out, relations, and invariants. " +
      "An actor is who or what causes change. A transition moves one concept along one state axis: concept, axis, from, to, actors, touches, rules, check. " +
      `${MODEL_GUIDE.join(" ")} ` +
      "invariants and rules are pointers: addresses such as app.links#SAVE-01 of rules that stay in the feature documents that own them. Never move or copy a rule into the domain document; add the rule where it belongs first, then point to it. " +
      "sources cite the code behind a concept or transition (path, start_line, end_line, an exact quote); they are checked like a rule's citations and kept as evidence beside the file. " +
      "Entries are found by slug: a new slug adds, a known one updates only the fields given. A field left out stays, null takes it out, a list replaces the list, and state, derived and relations are merged by key. " +
      "All or nothing: the model that would result is validated first (unique slugs, names and aliases; references to concepts that exist, and under actors to actors or concepts that exist; from and to declared on the axis; pointers that name a rule in force; quotes that are in the code), and when anything fails nothing is written and problems says what. " +
      "That is the only refusal: entries carry no label and wait for nobody's approval, so correct the call and send it again. Only the entries named are rewritten; the rest of the file stays byte for byte. Recorded with this tool's name; nothing is committed and no model is called.",
    input: DomainInput,
    annotations: { ...WRITE, idempotentHint: true },
    call: async (input: z.infer<typeof DomainInput>, context) => {
      const found = await project(context, true);
      const { allow_dirty: allowDirty, concepts, actors, transitions, ...rest } = input;
      const lines = <T extends { sources?: z.infer<typeof code> | null | undefined }>({ sources, ...entry }: T) => ({
        ...entry,
        ...(sources === undefined ? {} : { sources: sources === null ? null : sources.map((c) => ({ path: c.path, lines: [c.start_line, c.end_line] as [number, number], quote: c.quote })) }),
      });
      const report = await recordDomain(
        found,
        { ...rest, ...(concepts === undefined ? {} : { concepts: concepts.map(lines) }), ...(actors === undefined ? {} : { actors }), ...(transitions === undefined ? {} : { transitions: transitions.map(lines) }) },
        { acting: acting(context, "record_domain"), ...writing(context, found), allowDirty: allowDirty === true, yes: true, now: context.now },
      );
      const results = plain(report.results.map((r) => ({ type: r.type, slug: r.slug, ...(r.renamedTo === undefined ? {} : { renamed_to: r.renamedTo }), outcome: r.outcome, ...(r.message === null ? {} : { message: r.message }) })));
      if (!report.ok) throw refusal(report.message, report.write, { results: results as never, problems: plain(report.problems) as never });
      return plain({
        ok: true,
        document: report.document,
        path: report.path,
        document_created: report.documentCreated,
        results,
        ...(report.evidence === null ? {} : { sources: { path: report.evidence.path, written: report.evidence.written } }),
        ...(report.notes.length > 0 ? { notes: report.notes } : {}),
      });
    },
  },
  {
    name: "inspect_concept",
    title: "Everything about one concept or actor",
    description:
      "Use it before changing how a concept or an actor behaves, to see all that depends on it: returns the entry by slug, name or alias with its YAML fields and cited code, " +
      "invariants (the addresses of the rules it names as always true), the transitions that change it, touch it or are caused by it (roles says which) with their cited code and the addresses of the rules that govern them, " +
      "mentions (every rule in force that names it in its text or examples, by address, with the words it uses), and the concepts related to it. " +
      "rules holds every rule of the answer once, with its label, status, text and file; the other lists name rules by address, and another entry is named only by its slug and name, never nested. " +
      "To read an entry and its surroundings into context, load_world with focus is much shorter. " +
      "An unknown name is answered with the names there are. Read-only; no model is called.",
    input: InspectInput,
    annotations: READ,
    call: async (input: z.infer<typeof InspectInput>, context) => {
      const found = await inspectConcept(await project(context, false), input);
      if (!found.ok || found.entry === null) throw new ToolError("not-found", found.message ?? "there is no such concept or actor; list_domain shows those there are");
      const entry = found.entry;
      return plain({
        document: found.document,
        path: found.path,
        matched: found.matched,
        entry: entry.type === "concept" ? conceptOut(entry, { type: entry.type, line: entry.line, ...cited(entry) }) : actorOut(entry, { type: entry.type, line: entry.line }),
        invariants: found.invariants.map((r) => r.address),
        transitions: found.transitions.map(touchingOut),
        rules: inspectionRules(found),
        mentions: found.mentions.map((m) => ({ address: m.address, as: [...m.as] })),
        related: found.related,
      });
    },
  },
  {
    name: "check_impact",
    title: "What a change to concepts or actors puts at stake",
    description:
      "Use it when planning or reviewing a change, with the concepts and actors it is about: returns what must go on holding and what is already open around them. load_world shows which concepts and actors there are. " +
      "rules holds every rule of the answer once, with its label, status, text and file; the other lists name rules by address. invariants: the rules those concepts name as always true. transitions: those that change or touch the concepts or are caused by the actors, each with the code it cites (path and lines) and the rules that govern it. " +
      "disputes: rules tied to them that the code contradicts now. unimplemented: rules tied to them that are not built yet or whose citation went stale; on those rules via says how each is tied (invariant, transition or mention). mentioning counts the rules that name them; inspect_concept lists those. " +
      "A name that is no concept or actor is listed under unknown with ok false, and the rest is answered all the same. The same files give the same answer. Read-only; no model is called.",
    input: ImpactInput,
    annotations: READ,
    call: async (input: z.infer<typeof ImpactInput>, context) => {
      if ((input.concepts?.length ?? 0) + (input.actors?.length ?? 0) === 0) throw new ToolError("invalid-input", "name at least one concept or actor, in concepts or actors; list_domain shows those there are");
      const report = await checkImpact(await project(context, false), input);
      const once = impactRules(report);
      return plain({
        ok: report.ok,
        ...(report.message === null ? {} : { message: report.message }),
        document: report.document,
        path: report.path,
        entries: report.entries,
        ...(report.unknown.length > 0 ? { unknown: report.unknown } : {}),
        invariants: once.invariants,
        transitions: report.transitions.map(touchingOut),
        rules: once.rules,
        disputes: once.disputes,
        unimplemented: once.unimplemented,
        mentioning: report.mentioning,
      });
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
      "Citations whose code only moved are repaired once the edits are adopted, without a model: repaired lists each with the place before and after, and ambiguous those whose quote is now in several files, which you cite again. " +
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
        ...(report.repaired.length > 0 ? { repaired: report.repaired } : {}),
        ...(report.ambiguous.length > 0 ? { ambiguous: report.ambiguous } : {}),
        ...(report.repairNote === null ? {} : { repair_note: report.repairNote }),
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
      "Advice covers rules without an example, observed rules that cite nothing or only documentation, documents that name no code paths, product and behavior documents that name files or functions, no product document, no decisions recorded, names of rules that do not exist, and IDs that rules in several documents share (shared-rule-id). " +
      "About the domain model it covers behavior rules with no domain document (no-domain-document), a rule that writes an alias where the concept has a canonical name (alias-in-rule), a stored state value no transition leads to (unreachable-state), transitions that name nobody who causes them (transition-without-actor), an invariants or rules pointer to a rule that was reworded (superseded-model-rule) and code cited for a concept or transition that is gone (domain-source-stale): act on each with record_domain or by rewording the rule. " +
      "About plans not marked done it covers fully cited slices whose decisions and domain model changes nobody answered for (slice-unanswered): answer with answer_slice; and a plan that names only implemented rules (plan-built): it can be closed. " +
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
