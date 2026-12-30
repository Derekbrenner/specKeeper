import { z } from "zod";
import { DOCUMENT_ID_PATTERN, LINK_RELS, LOCAL_ID_PATTERN, TagKeySchema, TagValueSchema, isBarePrefix } from "../documents/index.ts";

/**
 * Edit operations (APP-02). Each is plain data, validated here, so later
 * phases can build them from model output and command-line input alike.
 * Unknown fields are rejected: a misspelled field never silently does nothing.
 */

const MARKER_LIKE = /^\{[^}\r\n]*\}/;

/**
 * Text of a rule or an example: one line, not blank. Surrounding white space
 * is trimmed, because the document format does not keep it either.
 */
export const ItemTextSchema = z
  .string({ error: "must be a string" })
  .trim()
  .min(1, { error: "must not be blank" })
  .refine((s) => !/[\r\n\u2028\u2029]/.test(s), { error: "must be a single line" })
  .refine((s) => !MARKER_LIKE.test(s), { error: "must not start with braces, which would be read as a marker" });

/** The ID of an existing rule: any well-formed local ID, allocated or not. */
export const RuleIdSchema = z
  .string({ error: "must be a string" })
  .regex(LOCAL_ID_PATTERN, { error: "must match ^[A-Z][A-Z0-9_-]*$" });

/** An explicit ID for a new rule: a prefix and a number, such as LASER-01. */
export const NewRuleIdSchema = RuleIdSchema.refine((s) => !isBarePrefix(s), {
  error: "must end in a number, such as LASER-01",
});

/** A prefix to allocate the next ID from, such as LASER. */
export const PrefixSchema = RuleIdSchema.refine((s) => isBarePrefix(s), {
  error: "must be a prefix without a number, such as LASER",
});

/** The labels a rule under Requirements can carry. */
export const ACTIVE_LABELS = ["confirmed", "observed", "disputed"] as const;
export type ActiveLabel = (typeof ACTIVE_LABELS)[number];
const activeLabel = z.enum(ACTIVE_LABELS, { error: `must be one of ${ACTIVE_LABELS.join(", ")}` });

/**
 * Optional guard: the operation is refused with `label-mismatch` unless the
 * rule carries this label, or one of these, when the operation is applied.
 */
const expectLabel = z.union([activeLabel, z.array(activeLabel).min(1)]).optional();

const exampleFields = {
  /** One example. Shorthand for `examples` with one entry. */
  example: ItemTextSchema.optional(),
  examples: z.array(ItemTextSchema).optional(),
};
const oneExampleField = (v: { example?: string | undefined; examples?: string[] | undefined }): boolean =>
  v.example === undefined || v.examples === undefined;
const oneExampleFieldError = { error: "give example or examples, not both", path: ["examples"] };

/** Tags to give, by dimension: one value or several. */
export const TagsInputSchema = z
  .record(TagKeySchema, z.union([TagValueSchema.transform((v) => [v]), z.array(TagValueSchema).min(1, { error: "give at least one value" }).max(50, { error: "give at most 50 values" })]))
  .refine((v) => Object.keys(v).length <= 50, { error: "give at most 50 tags" });
export type TagsInput = z.input<typeof TagsInputSchema>;

/** The name of a sub-section of Requirements: the text of its `###` heading, on one line. */
export const SubSectionNameSchema = z
  .string({ error: "must be a string" })
  .trim()
  .min(1, { error: "must not be blank" })
  .max(120, { error: "must be at most 120 characters" })
  .refine((s) => !/[\r\n\u2028\u2029]/.test(s), { error: "must be a single line" })
  .refine((s) => !s.startsWith("#"), { error: "must be the heading's text, without #" });

/** The prose of a sub-section: Markdown without headings and without list items at the left margin, which would be read as rules. */
export const SubSectionProseSchema = z.string({ error: "must be a string" }).max(10_000, { error: "must be at most 10000 characters" });

const newRuleFields = {
  /** The new rule's ID. Give this or `prefix`. */
  id: NewRuleIdSchema.optional(),
  /** Allocate the next free ID with this prefix. Give this or `id`. */
  prefix: PrefixSchema.optional(),
  label: z.enum(["confirmed", "observed"], { error: "must be confirmed or observed" }),
  text: ItemTextSchema,
  ...exampleFields,
  /** The rule's own tags. Those the document gives it already are not repeated. */
  tags: TagsInputSchema.optional(),
  /**
   * The sub-section of Requirements the rule goes to the end of (DOC-15). One
   * the document does not have is created at the end of Requirements. Left
   * out, the rule goes after the last rule with its prefix, else to the end.
   */
  subsection: SubSectionNameSchema.optional(),
  /** Prose for the sub-section. Used only when the sub-section is created; one that exists keeps its own. */
  description: SubSectionProseSchema.optional(),
};
const describedSubSection = (v: { subsection?: string | undefined; description?: string | undefined }): boolean =>
  v.description === undefined || v.subsection !== undefined;
const describedSubSectionError = { error: "a description belongs to a sub-section; name one", path: ["description"] };
const idOrPrefix = (v: { id?: string | undefined; prefix?: string | undefined }): boolean =>
  (v.id === undefined) !== (v.prefix === undefined);
const idOrPrefixError = { error: "give exactly one of id and prefix", path: ["id"] };

/** A rule to add, without the `op` field. `createDocument` takes a list of these. */
export const NewRuleSchema = z
  .strictObject(newRuleFields)
  .refine(idOrPrefix, idOrPrefixError)
  .refine(oneExampleField, oneExampleFieldError)
  .refine(describedSubSection, describedSubSectionError);
export type NewRule = z.infer<typeof NewRuleSchema>;

/**
 * Add a confirmed or observed rule with its examples. The rule goes to the
 * end of the sub-section named; with none named, after the last rule with its
 * prefix, else to the end of Requirements (DOC-15). The examples go to the end
 * of Examples.
 */
export const AddOperationSchema = z
  .strictObject({ op: z.literal("add"), ...newRuleFields })
  .refine(idOrPrefix, idOrPrefixError)
  .refine(oneExampleField, oneExampleFieldError)
  .refine(describedSubSection, describedSubSectionError);

/** Rewrite a rule's text, its examples' text, or both, in place under the same ID. */
export const RewriteOperationSchema = z
  .strictObject({
    op: z.literal("rewrite"),
    id: RuleIdSchema,
    text: ItemTextSchema.optional(),
    ...exampleFields,
    expectLabel,
  })
  .refine(oneExampleField, oneExampleFieldError)
  .refine((v) => v.text !== undefined || v.example !== undefined || v.examples !== undefined, {
    error: "give text, example or examples",
    path: ["text"],
  });

/** Set a rule's label: remove the marker (confirmed) or set `{observed}` or `{disputed}`. */
export const SetMarkerOperationSchema = z.strictObject({
  op: z.literal("set-marker"),
  id: RuleIdSchema,
  label: activeLabel,
  expectLabel,
});

/** Move a rule and its examples to History with `{retired}`. */
export const RetireOperationSchema = z.strictObject({
  op: z.literal("retire"),
  id: RuleIdSchema,
  expectLabel,
});

/**
 * Take an observed rule and its examples out of the document altogether
 * (NEW-10). A rule a person decided on is refused: it goes to History.
 */
export const RemoveOperationSchema = z.strictObject({
  op: z.literal("remove"),
  id: RuleIdSchema,
  expectLabel,
});

/**
 * Move a confirmed or disputed rule and its examples to History with
 * `{superseded NEW}` and add the replacement as a confirmed rule under NEW,
 * the next free ID with the old rule's prefix.
 */
export const SupersedeOperationSchema = z
  .strictObject({
    op: z.literal("supersede"),
    id: NewRuleIdSchema,
    text: ItemTextSchema,
    ...exampleFields,
    expectLabel,
  })
  .refine(oneExampleField, oneExampleFieldError);

/**
 * Give every rule tagged with a bare prefix, such as `[SHIELD]`, the next free
 * ID, and its examples the same one (NEW-07). `prefix` limits it to one prefix.
 */
export const AllocateIdsOperationSchema = z.strictObject({
  op: z.literal("allocate-ids"),
  prefix: PrefixSchema.optional(),
});

/**
 * Take out every entry of `rule_tags` that names no rule of the document:
 * what is left when someone deletes a rule by hand. `check` names each one.
 */
export const DropStaleTagsOperationSchema = z.strictObject({
  op: z.literal("drop-stale-tags"),
});

/**
 * Change the tags of one rule, or of the document when no `id` is given. The
 * document's tags are defaults for all its rules.
 */
export const TagOperationSchema = z
  .strictObject({
    op: z.literal("tag"),
    /** The rule. Left out, the document itself. */
    id: RuleIdSchema.optional(),
    /** Replaces every value the rule or document has in these dimensions. */
    set: TagsInputSchema.optional(),
    /** Dimensions to have no value in, an inherited one included. */
    remove: z.array(TagKeySchema).optional(),
    /** Dimensions in which the rule goes back to what the document says. */
    inherit: z.array(TagKeySchema).optional(),
  })
  .refine((v) => Object.keys(v.set ?? {}).length + (v.remove?.length ?? 0) + (v.inherit?.length ?? 0) > 0, { error: "give set, remove or inherit" })
  .refine((v) => v.id !== undefined || (v.inherit ?? []).length === 0, { error: "only a rule inherits; name one", path: ["inherit"] })
  .refine((v) => {
    const keys = [...Object.keys(v.set ?? {}), ...new Set(v.remove), ...new Set(v.inherit)];
    return new Set(keys).size === keys.length;
  }, { error: "a tag can be in only one of set, remove and inherit" });

/**
 * Take a confirmed or observed rule and its examples out of the document
 * because it is being moved to another one, which adds it in the same call
 * (`moveRequirements`). Unlike `remove` it is no rejection, and unlike
 * `retire` it leaves nothing in History: the rule lives on elsewhere.
 */
export const CutOperationSchema = z.strictObject({
  op: z.literal("cut"),
  id: RuleIdSchema,
  expectLabel,
});

/** The sections whose list items are rules, examples and archived rules. Operations on rules write them; prose never does. */
export const RULE_SECTIONS = ["Requirements", "Examples", "History"] as const;
export const isRuleSection = (heading: string): boolean => RULE_SECTIONS.some((s) => s.toLowerCase() === heading.trim().toLowerCase());

/** The heading of a prose section: one line, without the `##`. */
export const SectionHeadingSchema = z
  .string({ error: "must be a string" })
  .trim()
  .min(1, { error: "must not be blank" })
  .max(120, { error: "must be at most 120 characters" })
  .refine((s) => !/[\r\n\u2028\u2029]/.test(s), { error: "must be a single line" })
  .refine((s) => !s.startsWith("#"), { error: "must be the heading's text, without #" })
  .refine((s) => !isRuleSection(s), { error: "Requirements, Examples and History hold rules and are changed only by operations on rules" });

/**
 * Write the body of a prose section (Intent or any other `##` section that is
 * not Requirements, Examples or History), replacing what it holds. A section
 * that does not exist is added, before History or at the end. `body` null
 * takes the section out. Every byte outside the section stays as it is.
 */
export const SetSectionOperationSchema = z.strictObject({
  op: z.literal("set-section"),
  heading: SectionHeadingSchema,
  /** Markdown. It may use `###` and deeper headings, not `#` or `##`. */
  body: z.string({ error: "must be a string" }).max(100_000, { error: "must be at most 100000 characters" }).nullable(),
});

/**
 * Write the prose of a sub-section of Requirements that exists, replacing what
 * it holds; empty prose takes it out. The heading, the sub-section's rules and
 * every byte outside the prose stay as they are. A sub-section is created by
 * an `add` that names it, never here.
 */
export const SetSubSectionOperationSchema = z.strictObject({
  op: z.literal("set-subsection"),
  name: SubSectionNameSchema,
  prose: SubSectionProseSchema,
});

const metaLine = z
  .string({ error: "must be a string" })
  .min(1, { error: "must not be empty" })
  .refine((s) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s), { error: "must be a single line" });

/** Change the document's title, the globs of the code it covers, or its links to other documents. A field left out stays. */
export const SetMetaOperationSchema = z
  .strictObject({
    op: z.literal("set-meta"),
    title: metaLine.refine((s) => s.trim() !== "", { error: "must not be blank" }).optional(),
    /** Replaces the whole list. Empty takes the field out. */
    paths: z.array(metaLine).max(200).optional(),
    /** Replaces the whole list. Empty takes the field out. */
    links: z.array(z.strictObject({ rel: z.enum(LINK_RELS), target: z.string().regex(DOCUMENT_ID_PATTERN, { error: "must be a document ID" }) })).max(100).optional(),
  })
  .refine((v) => v.title !== undefined || v.paths !== undefined || v.links !== undefined, { error: "give title, paths or links" });

export const EditOperationSchema = z.discriminatedUnion("op", [
  AddOperationSchema,
  RewriteOperationSchema,
  SetMarkerOperationSchema,
  RetireOperationSchema,
  RemoveOperationSchema,
  SupersedeOperationSchema,
  AllocateIdsOperationSchema,
  DropStaleTagsOperationSchema,
  TagOperationSchema,
  CutOperationSchema,
  SetSectionOperationSchema,
  SetSubSectionOperationSchema,
  SetMetaOperationSchema,
]);

export type AddOperation = z.infer<typeof AddOperationSchema>;
export type RewriteOperation = z.infer<typeof RewriteOperationSchema>;
export type SetMarkerOperation = z.infer<typeof SetMarkerOperationSchema>;
export type RetireOperation = z.infer<typeof RetireOperationSchema>;
export type RemoveOperation = z.infer<typeof RemoveOperationSchema>;
export type SupersedeOperation = z.infer<typeof SupersedeOperationSchema>;
export type AllocateIdsOperation = z.infer<typeof AllocateIdsOperationSchema>;
export type DropStaleTagsOperation = z.infer<typeof DropStaleTagsOperationSchema>;
export type TagOperation = z.infer<typeof TagOperationSchema>;
export type CutOperation = z.infer<typeof CutOperationSchema>;
export type SetSectionOperation = z.infer<typeof SetSectionOperationSchema>;
export type SetSubSectionOperation = z.infer<typeof SetSubSectionOperationSchema>;
export type SetMetaOperation = z.infer<typeof SetMetaOperationSchema>;
export type EditOperation = z.infer<typeof EditOperationSchema>;

/** The examples an operation names, whichever field it used; undefined when it names none. */
export function examplesOf(op: { example?: string | undefined; examples?: string[] | undefined }): string[] | undefined {
  if (op.examples !== undefined) return op.examples;
  if (op.example !== undefined) return [op.example];
  return undefined;
}

/** One line per problem, `field: message`. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
    .join("; ");
}
