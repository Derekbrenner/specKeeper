/**
 * What the model may answer. The JSON Schema sent with a request is generated
 * from these definitions, so there is one source of truth.
 *
 * A wrong or unknown field makes the whole response invalid. Whether a cited
 * path, range or quote is real is not a matter of form: `verify.ts` decides
 * that per rule, so that one bad citation costs one rule (NEW-04).
 */
import { z } from "zod";
import { DOCUMENT_ID_PATTERN, DOCUMENT_KINDS } from "../documents/index.ts";
import { ItemTextSchema, NewRuleIdSchema, PrefixSchema } from "../edits/index.ts";
import { RelativePathSchema, relativePathProblem } from "../project/index.ts";

/** Asked of the model, per document and run (NEW-03). The caller enforces it with `limitRules`. */
export const DEFAULT_MAX_RULES = 12;
/** More than this is not an answer but a malfunction. */
export const LIMITS = { documents: 20, rules: 50, evidence: 10, tests: 20, findings: 500, paths: 50, text: 1000, quote: 2000 } as const;

const SINGLE_LINE = /^[^\r\n\u2028\u2029]*$/;
/** Also stated as a pattern, so the JSON Schema says it too. */
const itemText = ItemTextSchema.max(LIMITS.text).regex(SINGLE_LINE, { error: "must be a single line" });
const oneLine = z.string().trim().min(1).max(LIMITS.text).regex(SINGLE_LINE, { error: "must be a single line" });
const documentId = z.string().max(200).regex(DOCUMENT_ID_PATTERN, { error: "must match ^[a-z][a-z0-9_.-]*$" });

const LineNumber = z.int().min(1).max(10_000_000);
/** As proposed: not yet known to exist, nor to be a sensible path or range. */
export const ProposedEvidenceSchema = z.strictObject({
  path: z.string().min(1).max(500).describe("Path exactly as given in the material"),
  lines: z
    .array(LineNumber)
    .length(2)
    .describe("First and last line, 1-based and inclusive")
    .transform((l) => l as [number, number]),
  quote: z.string().min(1).max(LIMITS.quote).describe("Text copied exactly from inside those lines, without line numbers"),
});
export const ProposedTestSchema = z.strictObject({
  path: z.string().min(1).max(500),
  name: oneLine.describe("The test's name exactly as written in the test file"),
});
const evidence = z.array(ProposedEvidenceSchema).max(LIMITS.evidence);
const tests = z.array(ProposedTestSchema).max(LIMITS.tests);

export const ProposedRuleSchema = z.strictObject({
  prefix: PrefixSchema.max(40).describe("Upper-case tag for the behavior, without a number, such as LASER"),
  text: itemText.describe("One observable behavior in one sentence"),
  example: itemText.describe("One concrete example, from a test when there is one"),
  evidence,
  tests,
  confirm_hint: oneLine.nullable().describe("Why a person should decide on this rule; null when nothing stands out"),
});

export const ProposedDocumentSchema = z.strictObject({
  id: documentId,
  path: RelativePathSchema.max(500).regex(/\.md$/, { error: "must end in .md" }),
  kind: z.enum(DOCUMENT_KINDS),
  title: oneLine.max(200),
  paths: z
    .array(z.string().min(1).max(300).refine((s) => relativePathProblem(s) === null, { error: "must be a glob relative to the project root" }))
    .min(1)
    .max(LIMITS.paths),
  intent: oneLine.describe("What the code is for, in one sentence, without invented reasons"),
  rules: z.array(ProposedRuleSchema).max(LIMITS.rules),
});

/** The answer to a document request. */
export const DocumentResponseSchema = z.strictObject({ documents: z.array(ProposedDocumentSchema).max(LIMITS.documents) });

/**
 * What can have happened to a behavior (GIT-04). Reported by the model; what
 * follows for the rule is decided in code (GIT-05).
 */
export const FINDING_KINDS = ["behavior_unchanged", "behavior_changed", "behavior_removed", "behavior_new"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

const ruleId = NewRuleIdSchema.max(60).describe("The rule's ID as given, such as LASER-01");
const proposed = z.strictObject({ text: itemText, example: itemText });
const behavior = z.string().trim().min(1).max(LIMITS.text);

/** Every kind has the same nine fields; those that do not apply are null. */
export const FindingSchema = z.discriminatedUnion("kind", [
  z.strictObject({ doc: documentId, rule: ruleId, kind: z.literal("behavior_unchanged"), before: z.null(), after: z.null(), evidence, tests, proposed: z.null() }),
  z.strictObject({ doc: documentId, rule: ruleId, kind: z.literal("behavior_changed"), before: behavior, after: behavior, evidence, tests, proposed }),
  z.strictObject({
    doc: documentId,
    rule: ruleId,
    kind: z.literal("behavior_removed"),
    before: behavior,
    after: behavior.nullable(),
    evidence: evidence.describe("The removed lines, numbered as in the file before the change"),
    tests,
    proposed: z.null(),
  }),
  z.strictObject({
    doc: documentId.describe("The given document the new behavior belongs to"),
    rule: PrefixSchema.max(40).describe("Upper-case tag for the new behavior, without a number"),
    kind: z.literal("behavior_new"),
    before: z.null(),
    after: behavior,
    evidence,
    tests,
    proposed,
  }),
]);

/** The answer to a sync request. */
export const SyncResponseSchema = z.strictObject({ findings: z.array(FindingSchema).max(LIMITS.findings) });

export type ProposedEvidence = z.infer<typeof ProposedEvidenceSchema>;
export type ProposedTest = z.infer<typeof ProposedTestSchema>;
export type ProposedRule = z.infer<typeof ProposedRuleSchema>;
export type ProposedDocument = z.infer<typeof ProposedDocumentSchema>;
export type DocumentResponse = z.infer<typeof DocumentResponseSchema>;
export type Finding = z.infer<typeof FindingSchema>;
export type SyncResponse = z.infer<typeof SyncResponseSchema>;

/**
 * The JSON Schema for a provider's structured output. Rules it cannot state,
 * such as a valid path, are still checked by Zod on the way back.
 */
export function responseJsonSchema(schema: z.ZodType): Record<string, unknown> {
  // Without $schema: a validator that knows another draft would refuse the file for it.
  const { $schema: _, ...json } = z.toJSONSchema(schema, { io: "input" });
  return json;
}

/** Splits a document's rules at the limit, keeping the model's order. Report the rest rather than losing it silently. */
export function limitRules<R>(rules: readonly R[], max: number = DEFAULT_MAX_RULES): { readonly kept: R[]; readonly over: R[] } {
  return { kept: rules.slice(0, max), over: rules.slice(max) };
}
