/**
 * What the requirement actions accept. Everything here arrives from a command
 * line or from an agent's tool call, so it is untrusted: bounded in size,
 * strict about unknown fields, and never more than data (PRV-03).
 */
import { z } from "zod";
import { DOCUMENT_ID_PATTERN, TagKeySchema } from "../documents/index.ts";
import { ItemTextSchema, NewRuleIdSchema, PrefixSchema, SubSectionNameSchema, SubSectionProseSchema, TagsInputSchema } from "../edits/index.ts";
import { LineRangeSchema } from "../evidence/index.ts";
import { RelativePathSchema } from "../project/index.ts";

export const MAX_TEXT_CHARS = 2000;
export const MAX_EXAMPLES = 20;
export const MAX_QUOTE_CHARS = 4000;
export const MAX_REFERENCES = 50;
export const MAX_NOTE_CHARS = 500;
export const MAX_ID_CHARS = 100;
export const MAX_TAG_TARGETS = 200;
const MAX_PATH_CHARS = 1000;

const bounded = (max: number, what: string) => z.string({ error: "must be a string" }).max(max, { error: `must be at most ${max} characters${what}` });

/** One line of rule or example text: not blank, no line break, no leading `{marker}`. */
export const RequirementTextSchema = bounded(MAX_TEXT_CHARS, "").pipe(ItemTextSchema);
const oneLine = (max: number) =>
  bounded(max, "")
    .trim()
    .min(1, { error: "must not be blank" })
    .refine((s) => !/[\r\n\u2028\u2029]/.test(s), { error: "must be a single line" });
export const NoteSchema = oneLine(MAX_NOTE_CHARS);
const PathSchema = bounded(MAX_PATH_CHARS, "").pipe(RelativePathSchema);
export const DocumentIdSchema = bounded(MAX_ID_CHARS, "").regex(DOCUMENT_ID_PATTERN, { error: "must be a document ID such as combat.weapons: lower case letters, digits, '.', '-' and '_', starting with a letter" });
export const AddressSchema = bounded(2 * MAX_ID_CHARS + 1, "").regex(/^[a-z][a-z0-9_.-]*#[A-Z][A-Z0-9_-]*$/, { error: "must be a rule's address such as combat.weapons#LASER-01" });
/** What names one rule: its address, or its ID alone when one rule in force has it (ADDR-01). `resolveRule` says which rule that is. */
export const RuleReferenceSchema = bounded(2 * MAX_ID_CHARS + 1, "").regex(/^(?:[a-z][a-z0-9_.-]*#)?[A-Z][A-Z0-9_-]*$/, { error: "must be a rule's address such as combat.weapons#LASER-01, or its ID alone such as LASER-01" });
/** A rule as above, or a whole document by its ID. */
const TargetSchema = bounded(2 * MAX_ID_CHARS + 1, "").regex(/^(?:[a-z][a-z0-9_.-]*(?:#[A-Z][A-Z0-9_-]*)?|[A-Z][A-Z0-9_-]*)$/, { error: "must be a rule's address such as combat.weapons#LASER-01, its ID alone such as LASER-01, or a document ID such as combat.weapons" });

export const AddRequirementSchema = z
  .strictObject({
    /** The document to add to. It is created when no document has this ID. */
    document: DocumentIdSchema,
    /** An explicit ID for the rule, such as LASER-02. Give this or `prefix`, or neither. */
    id: bounded(MAX_ID_CHARS, "").pipe(NewRuleIdSchema).optional(),
    /** The next free ID with this prefix is allocated, such as LASER. */
    prefix: bounded(MAX_ID_CHARS, "").pipe(PrefixSchema).optional(),
    text: RequirementTextSchema,
    examples: z.array(RequirementTextSchema).min(1, { error: "give at least one example" }).max(MAX_EXAMPLES, { error: `give at most ${MAX_EXAMPLES} examples` }),
    /** For a document that is created: its title, and globs naming the code it covers. */
    title: oneLine(200).optional(),
    // Globs over the project's own files: a pattern that leaves the project matches nothing and is refused.
    paths: z.array(oneLine(MAX_PATH_CHARS).pipe(RelativePathSchema)).max(MAX_REFERENCES).optional(),
    /** Tags for the rule, by dimension, beside those the document gives all its rules. */
    tags: TagsInputSchema.optional(),
    /** The sub-section of Requirements the rule goes to the end of. One the document does not have is created at the end of Requirements (BATCH-05). */
    subsection: SubSectionNameSchema.optional(),
    /** The sub-section's description, used only when this rule creates it. */
    description: SubSectionProseSchema.optional(),
    /** Why it was added, for whoever audits it later. Kept in the evidence, not in the document. */
    note: NoteSchema.optional(),
  })
  .refine((v) => v.id === undefined || v.prefix === undefined, { error: "give id or prefix, not both", path: ["id"] })
  .refine((v) => v.description === undefined || v.subsection !== undefined, { error: "a description belongs to a sub-section; name one with subsection", path: ["description"] });
export type AddRequirementInput = z.input<typeof AddRequirementSchema>;

export const CodeReferenceSchema = z.strictObject({
  path: PathSchema,
  /** First and last line, 1-based and inclusive. */
  lines: LineRangeSchema,
  /** Text found inside those lines: the code that shows the behavior. */
  quote: z.string({ error: "must be a string" }).min(1, { error: "must not be empty" }).max(MAX_QUOTE_CHARS, { error: `must be at most ${MAX_QUOTE_CHARS} characters` }),
});
export const TestReferenceInputSchema = z.strictObject({ path: PathSchema, name: oneLine(500) });
export type CodeReference = z.infer<typeof CodeReferenceSchema>;
export type TestReferenceInput = z.infer<typeof TestReferenceInputSchema>;

export const MarkImplementedSchema = z
  .strictObject({
    address: RuleReferenceSchema,
    /** The code that implements the rule. Replaces what was cited. Left out, the recorded citations stay and are checked again. */
    code: z.array(CodeReferenceSchema).min(1, { error: "cite at least one place in the code" }).max(MAX_REFERENCES).optional(),
    /** Tests that cover it. Replaces what was named. Left out, the recorded tests stay. */
    tests: z.array(TestReferenceInputSchema).max(MAX_REFERENCES).optional(),
    note: NoteSchema.optional(),
  })
  .refine((v) => v.code !== undefined || v.tests !== undefined, { error: "cite code, name a test, or both", path: ["code"] });
export type MarkImplementedInput = z.input<typeof MarkImplementedSchema>;

export const ClearImplementationSchema = z.strictObject({ address: RuleReferenceSchema, note: NoteSchema.optional() });
export type ClearImplementationInput = z.input<typeof ClearImplementationSchema>;

/** Reword a rule in force at a person's request (PLAN-01). */
export const RewordRequirementSchema = z.strictObject({
  address: RuleReferenceSchema,
  /** The new wording. */
  text: RequirementTextSchema,
  /** Examples of the new wording. The old rule keeps its own in History. */
  examples: z.array(RequirementTextSchema).max(MAX_EXAMPLES, { error: `give at most ${MAX_EXAMPLES} examples` }).optional(),
  /** Why, for whoever reads the work list. */
  note: NoteSchema.optional(),
});
export type RewordRequirementInput = z.input<typeof RewordRequirementSchema>;

/** Remove a rule in force at a person's request (PLAN-03), or dismiss one that is listed as code to remove. */
export const RemoveRequirementSchema = z.strictObject({ address: RuleReferenceSchema, note: NoteSchema.optional() });
export type RemoveRequirementInput = z.input<typeof RemoveRequirementSchema>;

/**
 * Mark rules implemented without citing code, or take such marks back
 * (MARK-01). Rules are named by address, by document, or as all of them;
 * a filter narrows whichever was named.
 */
export const MarkUncitedSchema = z
  .strictObject({
    /** True to mark implemented, false to mark not implemented again. */
    implemented: z.boolean(),
    /** Rules by address, and whole documents by ID. */
    targets: z
      .array(TargetSchema)
      .max(MAX_TAG_TARGETS)
      .optional(),
    /** Every rule in the project that passes the filter. Needed when no target is named, so that nothing is marked by an empty call. */
    all: z.boolean().optional(),
    note: NoteSchema.optional(),
  })
  .refine((v) => (v.targets?.length ?? 0) > 0 || v.all === true, { error: "name rules or documents, or say all", path: ["targets"] });
export type MarkUncitedInput = z.input<typeof MarkUncitedSchema>;

const keys = z.array(TagKeySchema).max(50).optional();
export const TagRulesSchema = z
  .strictObject({
    /** Rules by address, and documents by ID for the defaults of all their rules. */
    targets: z
      .array(TargetSchema)
      .min(1, { error: "name at least one rule or document" })
      .max(MAX_TAG_TARGETS),
    /** New values by dimension: one or several. They replace what was there. */
    set: TagsInputSchema.optional(),
    /** Dimensions to have no value in, an inherited one included. */
    remove: keys,
    /** For rules: dimensions in which the document's default applies again. */
    inherit: keys,
  })
  .refine((v) => Object.keys(v.set ?? {}).length + (v.remove?.length ?? 0) + (v.inherit?.length ?? 0) > 0, { error: "say what to change: set, remove or inherit" })
  .refine((v) => {
    const all = [...Object.keys(v.set ?? {}), ...new Set(v.remove), ...new Set(v.inherit)];
    return new Set(all).size === all.length;
  }, { error: "a tag can be in only one of set, remove and inherit" });
export type TagRulesInput = z.input<typeof TagRulesSchema>;

/** One line per problem, `field: message`. */
export function describeInput(error: z.ZodError): string {
  return error.issues.map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");
}
