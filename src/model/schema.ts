/**
 * What the model may answer. The JSON Schema sent with a request is generated
 * from these definitions, so there is one source of truth.
 *
 * A wrong or unknown field makes the whole response invalid. Whether a cited
 * path, range or quote is real is not a matter of form: `verify.ts` decides
 * that per rule, so that one bad citation costs one rule (NEW-04).
 */
import { z } from "zod";
import { CARDINALITIES, CONCEPT_KINDS, DOCUMENT_ID_PATTERN, DOCUMENT_KINDS } from "../documents/index.ts";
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
 * What a finding is about (NEW-14): `behavior` anybody could observe,
 * `implementation`, an exact value needed to run, configure or connect to the
 * product, or `domain`, what the code defines of the things the product keeps:
 * a type, its states, who acts and what changes state (ONT-02).
 */
export const FINDING_LEVELS = ["behavior", "implementation", "domain"] as const;

/** Something the code does, as one reading request found it (NEW-15). Raw material for rules, not a rule. */
export const CodeFindingSchema = z.strictObject({
  statement: oneLine.describe("One thing the code does that a person using the product would notice, or one value needed to run, configure or connect to it, in one sentence"),
  level: z.enum(FINDING_LEVELS).describe("behavior, controls included; or implementation for an exact value needed to run, configure or connect to the product, such as a port, a setting name or a file location; or domain for a kind of thing the product keeps, its states, who acts on it or a change of state, citing the type, schema or table that defines it"),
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

// ---------------------------------------------------------------------------
// The domain model (ONT-02). What `model/domain.ts` asks for and checks; here so that a sync answer can carry it too.
// ---------------------------------------------------------------------------

const termLine = z.string().trim().min(1).max(200).regex(SINGLE_LINE, { error: "must be a single line" });
const domainWords = z.string().trim().min(1).max(LIMITS.text);
/** Not held to the pattern here: a wrong slug costs its entry, not the answer. */
const entrySlug = z.string().min(1).max(100).describe("Lower-case key such as trust-label: letters, digits, '-' and '_', starting with a letter");
const ruleAddress = z.string().min(1).max(300).describe("The address of a rule exactly as given in the material, such as shop.cart#LIMIT-01");
const MAX_DOMAIN_ENTRIES = 200;
const MAX_DOMAIN_VALUES = 100;
const stateAxis = z.strictObject({ name: termLine.describe("The property's name, such as status: one word of letters, digits, '-' and '_'"), values: z.array(termLine).max(MAX_DOMAIN_VALUES).describe("The values it can hold; for stored state the first is the one an instance starts in") });

export const ProposedConceptSchema = z.strictObject({
  slug: entrySlug,
  kind: z.enum(CONCEPT_KINDS).describe("entity: it has an identity and a life of its own. value: it is told apart by what it holds only"),
  name: termLine.nullable().optional().describe("The one name rule text uses for it"),
  aliases: z.array(termLine).max(MAX_DOMAIN_VALUES).optional().describe("Other names for exactly the same thing; never a kind, part, state or example of it"),
  identity: domainWords.nullable().optional().describe("What tells one instance from another, in words"),
  summary: domainWords.nullable().optional().describe("What it is, in one or two sentences"),
  state: z.array(stateAxis).max(MAX_DOMAIN_VALUES).optional().describe("State the code stores that changes over an instance's life, one entry per axis; never a kind that is fixed"),
  derived: z.array(stateAxis).max(MAX_DOMAIN_VALUES).optional().describe("Properties the code works out from other data and does not store"),
  relations: z.array(z.strictObject({ name: termLine.describe("One word of letters, digits, '-' and '_', such as placed_by; no phrase with spaces"), to: entrySlug, cardinality: z.enum(CARDINALITIES).nullable().optional() })).max(MAX_DOMAIN_VALUES).optional(),
  invariants: z.array(ruleAddress).max(MAX_DOMAIN_VALUES).optional().describe("Addresses of the few given rules that must hold whichever feature changes it; not every rule that mentions it"),
  evidence: evidence.optional().describe("The code that defines it: its type, schema or table"),
});

export const ProposedActorSchema = z.strictObject({
  slug: entrySlug,
  name: termLine.nullable().optional(),
  aliases: z.array(termLine).max(MAX_DOMAIN_VALUES).optional(),
  summary: domainWords.nullable().optional(),
});

export const ProposedTransitionSchema = z.strictObject({
  slug: entrySlug,
  concept: entrySlug.describe("The slug of the concept that changes"),
  axis: termLine.nullable().optional().describe("The state axis of that concept it moves along"),
  from: z.array(termLine).max(MAX_DOMAIN_VALUES).optional().describe("The values it starts from; empty when it creates the instance"),
  to: termLine.nullable().optional(),
  actors: z.array(entrySlug).max(MAX_DOMAIN_VALUES).optional().describe("Slugs of whoever the governing rule names as the doer: actors, and concepts that themselves act"),
  touches: z.array(entrySlug).max(MAX_DOMAIN_VALUES).optional().describe("Slugs of other concepts it reads or changes"),
  rules: z.array(ruleAddress).max(MAX_DOMAIN_VALUES).optional().describe("Addresses of the given rules that govern it"),
  check: termLine.nullable().optional().describe("The identifier of the check in the code that guards it"),
  summary: domainWords.nullable().optional(),
  evidence: evidence.optional().describe("The code that carries it out"),
});

const removedEntry = z.strictObject({ type: z.enum(["concept", "actor", "transition"]), slug: entrySlug });

/** The answer to a domain request, and the part of a sync or audit answer that is about the Model. */
export const DomainResponseSchema = z.strictObject({
  concepts: z.array(ProposedConceptSchema).max(MAX_DOMAIN_ENTRIES),
  actors: z.array(ProposedActorSchema).max(MAX_DOMAIN_ENTRIES),
  transitions: z.array(ProposedTransitionSchema).max(MAX_DOMAIN_ENTRIES),
  /** Sync only: entries of the Model whose code the change took away. */
  removed: z.array(removedEntry).max(MAX_DOMAIN_ENTRIES).optional().describe("Entries of the given model whose code is gone; leave out when there is none"),
});
export type ProposedConcept = z.infer<typeof ProposedConceptSchema>;
export type ProposedActor = z.infer<typeof ProposedActorSchema>;
export type ProposedTransition = z.infer<typeof ProposedTransitionSchema>;
export type DomainResponse = z.infer<typeof DomainResponseSchema>;

/** The answer to a sync request. `domain` is what the change did to the domain model, when the request carried one (ONT-01). */
export const SyncResponseSchema = z.strictObject({
  findings: z.array(FindingSchema).max(LIMITS.findings),
  domain: DomainResponseSchema.optional().describe("What the change did to the given domain model; leave out when the request gives none or the change does not touch it"),
});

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
