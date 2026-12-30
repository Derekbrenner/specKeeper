/**
 * What the authoring actions accept. It arrives from a command line or an
 * agent's tool call, so it is untrusted: bounded, strict about unknown
 * fields, and never more than data (PRV-03).
 */
import { z } from "zod";
import { DOCUMENT_KINDS, LINK_RELS } from "../documents/index.ts";
import { NewRuleIdSchema, PrefixSchema, SectionHeadingSchema, SubSectionNameSchema, SubSectionProseSchema, TagsInputSchema } from "../edits/index.ts";
import { AddressSchema, CodeReferenceSchema, DocumentIdSchema, MAX_EXAMPLES, MAX_NOTE_CHARS, MAX_REFERENCES, TestReferenceInputSchema } from "../requirements/index.ts";
import { NoteSchema, RequirementTextSchema } from "../requirements/schema.ts";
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
    refines: AddressSchema.optional(),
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
  addresses: z.array(AddressSchema).min(1, { error: "name at least one rule" }).max(MAX_MOVED),
  /** The document they go to. It must exist. */
  to: DocumentIdSchema,
});
export type MoveRequirementsInput = z.input<typeof MoveRequirementsSchema>;

const field = line(MAX_FIELD_CHARS);
const title = line(120).refine((s) => !s.startsWith("#"), { error: "must be the title's text, without #" });
const rules = z.array(AddressSchema).max(20);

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
