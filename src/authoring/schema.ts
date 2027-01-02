/**
 * What the authoring actions accept. It arrives from a command line or an
 * agent's tool call, so it is untrusted: bounded, strict about unknown
 * fields, and never more than data (PRV-03).
 */
import { z } from "zod";
import { DOMAIN_DETAILS } from "../context/index.ts";
import { CARDINALITIES, CONCEPT_KINDS, DOCUMENT_KINDS, LINK_RELS, PROPERTY_NAME_PATTERN, SLUG_PATTERN } from "../documents/index.ts";
import { NewRuleIdSchema, PrefixSchema, SectionHeadingSchema, SubSectionNameSchema, SubSectionProseSchema, TagsInputSchema } from "../edits/index.ts";
import { CodeReferenceSchema, DocumentIdSchema, MAX_EXAMPLES, MAX_NOTE_CHARS, MAX_REFERENCES, TestReferenceInputSchema } from "../requirements/index.ts";
import { NoteSchema, RequirementTextSchema, RuleReferenceSchema } from "../requirements/schema.ts";
import { RelativePathSchema } from "../project/index.ts";

export const MAX_SECTION_CHARS = 60_000;
export const MAX_SECTIONS = 30;
export const MAX_REQUIREMENTS = 60;
export const MAX_MOVED = 200;
export const MAX_FIELD_CHARS = 1200;
export const MAX_DETAIL_CHARS = 12_000;
export const MAX_ENTRIES = 40;

const line = (max: number) =>
  z
    .string({ error: "must be a string" })
    .max(max, { error: `must be at most ${max} characters` })
    .trim()
    .min(1, { error: "must not be blank" })
    .refine((s) => !/[\r\n\u2028\u2029]/.test(s), { error: "must be a single line" });
const glob = line(1000).pipe(RelativePathSchema);
const body = z.string({ error: "must be a string" }).max(MAX_SECTION_CHARS, { error: `must be at most ${MAX_SECTION_CHARS} characters` });

export const WriteDocumentSchema = z.strictObject({
  id: DocumentIdSchema,
  /** For a new document. Default behavior. */
  kind: z.enum(DOCUMENT_KINDS, { error: `must be one of ${DOCUMENT_KINDS.join(", ")}` }).optional(),
  /** Needed for a new document; changes the title of one that exists. */
  title: line(200).optional(),
  /** Globs naming the code the document covers. Replaces the list. */
  paths: z.array(glob).max(MAX_REFERENCES).optional(),
  /** Links to other documents. Replaces the list. */
  links: z.array(z.strictObject({ rel: z.enum(LINK_RELS, { error: `must be one of ${LINK_RELS.join(", ")}` }), target: DocumentIdSchema })).max(MAX_REFERENCES).optional(),
  /** The Intent section: what the document is for, in a paragraph. */
  intent: body.optional(),
  /** Prose sections by heading. Each replaces the section of that heading; null takes it out. */
  sections: z.array(z.strictObject({ heading: SectionHeadingSchema, body: body.nullable() })).max(MAX_SECTIONS).optional(),
  /** Descriptions of sub-sections of Requirements that exist, by name. Each replaces the prose under that heading; empty takes it out. Their rules stay as they are (PROSE-04). */
  subsections: z.array(z.strictObject({ name: SubSectionNameSchema, description: SubSectionProseSchema })).max(MAX_SECTIONS).optional(),
});
export type WriteDocumentInput = z.input<typeof WriteDocumentSchema>;

export const RemoveDocumentSchema = z.strictObject({ id: DocumentIdSchema });
export type RemoveDocumentInput = z.input<typeof RemoveDocumentSchema>;

/** One requirement of `addRequirements`. Checked one by one, so that a mistake in one does not hold back the others. */
export const NewRequirementSchema = z
  .strictObject({
    text: RequirementTextSchema,
    examples: z.array(RequirementTextSchema).min(1, { error: "give at least one example" }).max(MAX_EXAMPLES, { error: `give at most ${MAX_EXAMPLES} examples` }),
    id: z.string().max(100).pipe(NewRuleIdSchema).optional(),
    prefix: z.string().max(100).pipe(PrefixSchema).optional(),
    tags: TagsInputSchema.optional(),
    /** Where the code shows the behavior. Needed for basis `code`. */
    code: z.array(CodeReferenceSchema).max(MAX_REFERENCES).optional(),
    tests: z.array(TestReferenceInputSchema).max(MAX_REFERENCES).optional(),
    /** The general rule this one restates with today's exact values. */
    refines: RuleReferenceSchema.optional(),
    /** The sub-section of Requirements the rule goes to the end of; one the document does not have is created at the end of Requirements (BATCH-05). */
    subsection: SubSectionNameSchema.optional(),
    /** The sub-section's description, used only when this rule creates it. */
    description: SubSectionProseSchema.optional(),
    note: NoteSchema.optional(),
  })
  .refine((v) => v.id === undefined || v.prefix === undefined, { error: "give id or prefix, not both", path: ["id"] })
  .refine((v) => v.description === undefined || v.subsection !== undefined, { error: "a description belongs to a sub-section; name one with subsection", path: ["description"] });
export type NewRequirementInput = z.input<typeof NewRequirementSchema>;

export const AddRequirementsSchema = z.strictObject({
  document: DocumentIdSchema,
  /**
   * - `code`: the rule describes what the code does today. Recorded observed,
   *   with its citations checked, so it shows as implemented.
   * - `request`: the owner asked for it. Recorded confirmed and unimplemented.
   */
  basis: z.enum(["code", "request"], { error: "must be code or request" }),
  requirements: z.array(z.unknown()).min(1, { error: "give at least one requirement" }).max(MAX_REQUIREMENTS, { error: `give at most ${MAX_REQUIREMENTS} requirements in one call` }),
  /** Only when the document is created by this call. */
  title: line(200).optional(),
  kind: z.enum(DOCUMENT_KINDS).optional(),
  paths: z.array(glob).max(MAX_REFERENCES).optional(),
  note: z.string().max(MAX_NOTE_CHARS).pipe(NoteSchema).optional(),
});
export type AddRequirementsInput = Omit<z.input<typeof AddRequirementsSchema>, "requirements"> & { readonly requirements: readonly NewRequirementInput[] };

export const MoveRequirementsSchema = z.strictObject({
  addresses: z.array(RuleReferenceSchema).min(1, { error: "name at least one rule" }).max(MAX_MOVED),
  /** The document they go to. It must exist. */
  to: DocumentIdSchema,
});
export type MoveRequirementsInput = z.input<typeof MoveRequirementsSchema>;

const field = line(MAX_FIELD_CHARS);
const title = line(120).refine((s) => !s.startsWith("#"), { error: "must be the title's text, without #" });
const rules = z.array(RuleReferenceSchema).max(20);

/** One decision: what was chosen, why, what hangs on it and where it is changed. Fields left out keep what the entry has. */
export const DecisionSchema = z.strictObject({
  /** What is decided, in a few words: "Speech engines". Identifies the entry. */
  title,
  choice: field.optional(),
  why: field.optional(),
  depends_on: field.optional(),
  change_in: field.optional(),
  /** Markdown kept under the entry: shipped text when it is short, or a faithful summary and a pointer. */
  detail: z.string().max(MAX_DETAIL_CHARS).optional(),
  rules: rules.optional(),
  remove: z.boolean().optional(),
});

/** One open question: behavior that may be accidental, for a person to decide. */
export const QuestionSchema = z.strictObject({
  title,
  question: field.optional(),
  today: field.optional(),
  rules: rules.optional(),
  /** Take it out, once it is decided. */
  remove: z.boolean().optional(),
});

export const RecordDecisionsSchema = z
  .strictObject({
    decisions: z.array(DecisionSchema).max(MAX_ENTRIES).optional(),
    questions: z.array(QuestionSchema).max(MAX_ENTRIES).optional(),
    /** Only when the project has no decisions document yet: the ID to give it. */
    document: DocumentIdSchema.optional(),
  })
  .refine((v) => (v.decisions?.length ?? 0) + (v.questions?.length ?? 0) > 0, { error: "give decisions, questions or both" });
export type RecordDecisionsInput = z.input<typeof RecordDecisionsSchema>;

// ---------------------------------------------------------------------------
// The domain model (ONT-01)
// ---------------------------------------------------------------------------

export const MAX_DOMAIN_ENTRIES = 200;
const MAX_DOMAIN_VALUES = 100;

const slug = z.string({ error: "must be a string" }).max(100, { error: "must be at most 100 characters" }).regex(SLUG_PATTERN, { error: "must be a slug such as trust-label: lower case letters, digits, '-' and '_', starting with a letter" });
const propertyName = z.string({ error: "must be a string" }).max(100, { error: "must be at most 100 characters" }).regex(PROPERTY_NAME_PATTERN, { error: "must be a name of letters, digits, '-' and '_', starting with a letter" });
/** A name or an alias: what rule text calls the entry. */
const term = line(200).refine((s) => !/[[\]`]/.test(s), { error: "must not hold brackets or backticks" });
const stateValue = line(200);
const words = z.string({ error: "must be a string" }).max(MAX_FIELD_CHARS, { error: `must be at most ${MAX_FIELD_CHARS} characters` }).trim().min(1, { error: "must not be blank" });
const sources = z.array(CodeReferenceSchema).max(MAX_REFERENCES);
const axes = z.record(propertyName, z.array(stateValue).max(MAX_DOMAIN_VALUES).nullable());
const keyed = { remove: z.boolean().optional() };
const notBoth = (v: { rename?: string | undefined; remove?: boolean | undefined }): boolean => !(v.remove === true && v.rename !== undefined);
const notBothError = { error: "give rename or remove, not both", path: ["rename"] };

/**
 * One concept of `recordDomain`, found by its slug. A field left out keeps
 * what the entry has, null takes it out, and a list replaces the list. A new
 * concept needs `kind`. Nothing here waits for a person: an entry has no
 * label and no approval (ONT-02).
 */
export const DomainConceptSchema = z
  .strictObject({
    /** The key other entries refer to it by. Identifies the entry. */
    slug,
    /** A new slug. Relations and transitions that name the old one follow, and so do its code sources. */
    rename: slug.optional(),
    ...keyed,
    kind: z.enum(CONCEPT_KINDS, { error: `must be one of ${CONCEPT_KINDS.join(", ")}` }).optional(),
    /** The canonical name in rule text; the slug stands in when there is none. */
    name: term.nullable().optional(),
    aliases: z.array(term).max(MAX_DOMAIN_VALUES).nullable().optional(),
    /** What tells one instance from another, in words. */
    identity: words.nullable().optional(),
    /** Stored state by axis. Each axis given replaces that axis's values, the first being the one an instance starts in; null takes the axis out. Axes not named stay. */
    state: axes.nullable().optional(),
    /** Derived properties by name, merged like `state`. */
    derived: axes.nullable().optional(),
    /** Relations by name, merged like `state`. */
    relations: z.record(propertyName, z.strictObject({ to: slug, cardinality: z.enum(CARDINALITIES, { error: `must be one of ${CARDINALITIES.join(", ")}` }).optional(), summary: words.optional() }).nullable()).nullable().optional(),
    /** Addresses of the rules that always hold for it. The rules stay in the documents that own them. */
    invariants: z.array(RuleReferenceSchema).max(MAX_DOMAIN_VALUES).nullable().optional(),
    summary: words.nullable().optional(),
    /** The code that shows it: path, lines and a quote, checked like a rule's citations and kept in the evidence file. Replaces what was cited; null or empty clears it. */
    sources: sources.nullable().optional(),
  })
  .refine(notBoth, notBothError);

/** One actor of `recordDomain`, found by its slug. */
export const DomainActorSchema = z
  .strictObject({
    slug,
    /** A new slug. Transitions that name the old one follow. */
    rename: slug.optional(),
    ...keyed,
    name: term.nullable().optional(),
    aliases: z.array(term).max(MAX_DOMAIN_VALUES).nullable().optional(),
    summary: words.nullable().optional(),
  })
  .refine(notBoth, notBothError);

/** One transition of `recordDomain`, found by its slug. A new one needs `concept`. */
export const DomainTransitionSchema = z
  .strictObject({
    slug,
    rename: slug.optional(),
    ...keyed,
    /** The slug of the concept that changes. */
    concept: slug.optional(),
    /** The state axis of that concept it moves along. */
    axis: propertyName.nullable().optional(),
    /** The value or values it starts from; none for a transition that creates the instance. */
    from: z.union([stateValue, z.array(stateValue).min(1, { error: "must name at least one value" }).max(MAX_DOMAIN_VALUES)], { error: "must be a state value or a list of them" }).nullable().optional(),
    to: stateValue.nullable().optional(),
    /** Slugs of the actors who can cause it. */
    actors: z.array(slug).max(MAX_DOMAIN_VALUES).nullable().optional(),
    /** Slugs of other concepts it reads or changes. */
    touches: z.array(slug).max(MAX_DOMAIN_VALUES).nullable().optional(),
    /** Addresses of the rules that govern it. */
    rules: z.array(RuleReferenceSchema).max(MAX_DOMAIN_VALUES).nullable().optional(),
    /** The identifier of the check in the code that guards it. */
    check: stateValue.nullable().optional(),
    summary: words.nullable().optional(),
    /** The code that carries it out, as for a concept. */
    sources: sources.nullable().optional(),
  })
  .refine(notBoth, notBothError);

export const RecordDomainSchema = z
  .strictObject({
    concepts: z.array(DomainConceptSchema).max(MAX_DOMAIN_ENTRIES).optional(),
    actors: z.array(DomainActorSchema).max(MAX_DOMAIN_ENTRIES).optional(),
    transitions: z.array(DomainTransitionSchema).max(MAX_DOMAIN_ENTRIES).optional(),
    /** Only when the project has no domain document yet: the ID to give it. Default `<namespace>.domain`, beside the product document. */
    document: DocumentIdSchema.optional(),
  })
  .refine((v) => (v.concepts?.length ?? 0) + (v.actors?.length ?? 0) + (v.transitions?.length ?? 0) > 0, { error: "give concepts, actors or transitions" });
export type DomainConceptInput = z.input<typeof DomainConceptSchema>;
export type DomainActorInput = z.input<typeof DomainActorSchema>;
export type DomainTransitionInput = z.input<typeof DomainTransitionSchema>;
export type RecordDomainInput = z.input<typeof RecordDomainSchema>;

/** What to read of the domain model beyond its lean entries (ONT-05). */
export const ListDomainSchema = z.strictObject({
  /** `code`: cited code with quotes. `rules`: the text of the rules pointed to. `mentions`: the rules that name each entry. */
  detail: z.array(z.enum(DOMAIN_DETAILS, { error: `must be one of ${DOMAIN_DETAILS.join(", ")}` })).max(DOMAIN_DETAILS.length).optional(),
});
export type ListDomainInput = z.input<typeof ListDomainSchema>;

/** A concept or an actor by slug, name or alias, in any case. */
export const InspectConceptSchema = z.strictObject({ name: line(200) });
export type InspectConceptInput = z.input<typeof InspectConceptSchema>;

export const CheckImpactSchema = z
  .strictObject({
    /** Concepts by slug, name or alias. */
    concepts: z.array(line(200)).max(50).optional(),
    /** Actors by slug, name or alias. */
    actors: z.array(line(200)).max(50).optional(),
  })
  .refine((v) => (v.concepts?.length ?? 0) + (v.actors?.length ?? 0) > 0, { error: "name at least one concept or actor" });
export type CheckImpactInput = z.input<typeof CheckImpactSchema>;

/** How many steps around the focus `loadWorld` outlines at most. */
export const MAX_WORLD_DEPTH = 3;
export const WORLD_RULES = ["addresses", "text"] as const;

/** What of the domain model to load as text (ONT-03, ONT-04). */
export const LoadWorldSchema = z.strictObject({
  /** Concepts and actors to give in full, by slug, name or alias. None: an outline of the whole model. */
  focus: z.array(line(200)).max(50).optional(),
  /** How many relations or transitions away from the focus an entry may be to be outlined. */
  depth: z.int({ error: `must be a whole number from 0 to ${MAX_WORLD_DEPTH}` }).min(0, { error: "must be at least 0" }).max(MAX_WORLD_DEPTH, { error: `must be at most ${MAX_WORLD_DEPTH}` }).optional(),
  /** Whether rules are given as text or by address. Left out: text for the focus, addresses elsewhere. */
  rules: z.enum(WORLD_RULES, { error: `must be one of ${WORLD_RULES.join(", ")}` }).optional(),
  /** The most tokens the text may have, by estimate. */
  limit: z.int({ error: "must be a whole number of tokens" }).min(1, { error: "must be at least 1" }).optional(),
});
export type LoadWorldInput = z.input<typeof LoadWorldSchema>;
