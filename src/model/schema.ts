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

/**
 * How many new rules one sync adds to a document when nobody says otherwise.
 * `document` has no such number: named to a model it works as a target (NEW-03).
 */
export const DEFAULT_MAX_RULES = 12;
/** More than this is not an answer but a malfunction. */
export const LIMITS = { documents: 20, rules: 50, evidence: 10, tests: 20, findings: 500, groups: 30, paths: 50, text: 1000, quote: 2000 } as const;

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

/** Files that got no rules because they are not the project's own behavior (NEW-18), so that a person is told. */
const leftOut = z
  .array(z.strictObject({ path: z.string().min(1).max(500).describe("Path exactly as given in the material"), reason: oneLine.max(300).describe("What it is, such as a vendored library or a font license") }))
  .max(LIMITS.findings)
  .describe("Files without rules because they are vendored code, licenses, asset metadata or test fixtures; empty when there are none");

/** The answer to a document request. */
export const DocumentResponseSchema = z.strictObject({ documents: z.array(ProposedDocumentSchema).max(LIMITS.documents), left_out: leftOut.optional() });

/**
 * What a finding is about (NEW-14): `behavior` anybody could observe, or
 * `implementation`, an exact value needed to run, configure or connect to the
 * product.
 */
export const FINDING_LEVELS = ["behavior", "implementation"] as const;

/** Something the code does, as one reading request found it (NEW-15). Raw material for rules, not a rule. */
export const CodeFindingSchema = z.strictObject({
  statement: oneLine.describe("One thing the code does that a person using the product would notice, or one value needed to run, configure or connect to it, in one sentence"),
  level: z.enum(FINDING_LEVELS).describe("behavior, controls included; or implementation for an exact value needed to run, configure or connect to the product, such as a port, a setting name or a file location"),
  evidence,
  tests,
  confirm_hint: oneLine.nullable().describe("Why this looks like a decision a person should confirm; null when nothing stands out"),
});

/** The answer to a reading request: what a part of a feature's files shows. */
export const ReadingResponseSchema = z.strictObject({ findings: z.array(CodeFindingSchema).max(LIMITS.findings), left_out: leftOut });

/**
 * A feature whose document comes to fewer rules than this is written as a
 * flat list, whatever groups the model gives (NEW-27).
 */
export const MIN_RULES_FOR_SUBSECTIONS = 8;

/** Wider than what is written: `groupRules` decides per group, so that one that is too long costs that group and not the answer. */
const groupName = oneLine.max(200);

/** A part of a feature, as the writing request names it: it becomes a sub-section of Requirements when it holds (NEW-27). */
export const WrittenGroupSchema = z.strictObject({
  name: groupName.describe("The part of the feature as a heading of a few plain words, such as Placing bombs"),
  description: oneLine.describe("One or two sentences on what the rules of this part have in common. It states no requirement of its own"),
});

/** A rule as the writing request gives it. It cites nothing itself: that comes from the findings it names (NEW-21). */
export const WrittenRuleSchema = ProposedRuleSchema.omit({ evidence: true, tests: true }).extend({
  text: itemText.describe("One requirement in one sentence of plain words"),
  example: itemText.describe("One concrete case, with details that illustrate the rule"),
  findings: z.array(z.int()).max(LIMITS.findings).describe("The numbers of all findings this rule rests on"),
  group: groupName.nullable().optional().describe("The name of the group the rule belongs to, exactly as given under groups; null when it belongs to none"),
});

/** How much a wish weighs (NEW-20). A rule is written for a core wish only. */
export const WISH_WEIGHTS = ["core", "extra"] as const;

/** The answer to a writing request: one document's rules. */
export const WritingResponseSchema = z.strictObject({
  intent: oneLine.describe("What this is for, in one sentence, without invented reasons"),
  // First, so that the rules follow from it and not from the list of findings.
  asked_for: z
    .array(
      z.strictObject({
        want: oneLine.describe("One thing the person who wanted this might have asked for, in a few words"),
        weight: z.enum(WISH_WEIGHTS).describe("core: they would have said it unprompted, and without it this is not what they asked for. extra: it makes the product more complete, fair or pleasant, and without it or done differently it would still be what they asked for"),
      }),
    )
    .max(LIMITS.findings)
    .describe("What the person who wanted this would have asked for, weighed, before any rule is written"),
  // As many as there can be findings: a lower limit is shown to the model, which then writes up to it.
  rules: z.array(WrittenRuleSchema).max(LIMITS.findings),
  // Last, so that the rules are written as they would be without it. Optional: an answer without groups is a flat list.
  groups: z.array(WrittenGroupSchema).max(LIMITS.groups).optional().describe("The distinct parts of the feature that rules name as their group; empty when the rules are few or all about one thing"),
});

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
export type CodeFinding = z.infer<typeof CodeFindingSchema>;
export type ReadingResponse = z.infer<typeof ReadingResponseSchema>;
export type WrittenRule = z.infer<typeof WrittenRuleSchema>;
export type WrittenGroup = z.infer<typeof WrittenGroupSchema>;
export type WritingResponse = z.infer<typeof WritingResponseSchema>;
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
