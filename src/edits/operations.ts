import { z } from "zod";
import { LOCAL_ID_PATTERN, TagKeySchema, TagValueSchema, isBarePrefix } from "../documents/index.ts";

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
};
const idOrPrefix = (v: { id?: string | undefined; prefix?: string | undefined }): boolean =>
  (v.id === undefined) !== (v.prefix === undefined);
const idOrPrefixError = { error: "give exactly one of id and prefix", path: ["id"] };

/** A rule to add, without the `op` field. `createDocument` takes a list of these. */
export const NewRuleSchema = z.strictObject(newRuleFields).refine(idOrPrefix, idOrPrefixError).refine(oneExampleField, oneExampleFieldError);
export type NewRule = z.infer<typeof NewRuleSchema>;

/** Add a confirmed or observed rule, with its examples, at the end of Requirements and Examples. */
export const AddOperationSchema = z
  .strictObject({ op: z.literal("add"), ...newRuleFields })
  .refine(idOrPrefix, idOrPrefixError)
  .refine(oneExampleField, oneExampleFieldError);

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

export const EditOperationSchema = z.discriminatedUnion("op", [
  AddOperationSchema,
  RewriteOperationSchema,
  SetMarkerOperationSchema,
  RetireOperationSchema,
  RemoveOperationSchema,
  SupersedeOperationSchema,
  AllocateIdsOperationSchema,
  TagOperationSchema,
]);

export type AddOperation = z.infer<typeof AddOperationSchema>;
export type RewriteOperation = z.infer<typeof RewriteOperationSchema>;
export type SetMarkerOperation = z.infer<typeof SetMarkerOperationSchema>;
export type RetireOperation = z.infer<typeof RetireOperationSchema>;
export type RemoveOperation = z.infer<typeof RemoveOperationSchema>;
export type SupersedeOperation = z.infer<typeof SupersedeOperationSchema>;
export type AllocateIdsOperation = z.infer<typeof AllocateIdsOperationSchema>;
export type TagOperation = z.infer<typeof TagOperationSchema>;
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
