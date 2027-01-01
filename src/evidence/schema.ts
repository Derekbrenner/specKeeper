import { z } from "zod";
import { DOCUMENT_ID_PATTERN, LOCAL_ID_PATTERN, SLUG_PATTERN } from "../documents/index.ts";
import { RelativePathSchema } from "../project/index.ts";

/**
 * The committed evidence file, `.speckeeper/evidence/<document id>.json`
 * (DOC-07, DOC-11). Everything in it travels to every clone, so it holds no
 * session text, secret or absolute path (PRV-04): paths must be relative to
 * the project root, and a session is cited by ID and byte offsets alone.
 * Unknown fields are rejected. A new optional field is added here first.
 */
export const EVIDENCE_SCHEMA_VERSION = 1;

export const DigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/, { error: "must be sha256: and 64 hex digits" });
/** A full commit ID, or "unknown" without Git (NEW-01). */
export const CommitSchema = z.string().regex(/^(?:unknown|[0-9a-f]{40}|[0-9a-f]{64})$/, { error: "must be a full commit ID or unknown" });
const TimeSchema = z.iso.datetime({ error: "must be a UTC time such as 2026-01-31T12:00:00Z" });
const LocalIdSchema = z.string().regex(LOCAL_ID_PATTERN, { error: "must match ^[A-Z][A-Z0-9_-]*$" });
const line = z.string().min(1).refine((s) => !/[\r\n]/.test(s), { error: "must be a single line" });
/** First and last line, 1-based and inclusive. */
export const LineRangeSchema = z
  .tuple([z.int().min(1), z.int().min(1)])
  .refine(([from, to]) => from <= to, { error: "must run from first to last line" });

/** Lines of the analyzed commit that show the behavior. */
export const SourceReferenceSchema = z.strictObject({
  path: RelativePathSchema,
  lines: LineRangeSchema,
  /** Text found inside the range. */
  quote: z.string().min(1).optional(),
});
/** A pointer to a covering test. It never claims that the test passes (REV-05). */
export const TestReferenceSchema = z.strictObject({ path: RelativePathSchema, name: line });

/** Why a rule is `{disputed}`, or a known regression (GIT-05, GIT-06). */
export const DisputeSchema = z.strictObject({
  /** `regression` once `resolve --regression` has accepted the rule over the code. */
  status: z.enum(["open", "regression"]),
  kind: z.enum(["changed", "removed"]),
  commit: CommitSchema,
  path: RelativePathSchema,
  hunk: z.string(),
  before: z.string(),
  after: z.string(),
  sources: z.array(SourceReferenceSchema).default([]),
  tests: z.array(TestReferenceSchema).default([]),
  /** The replacement `resolve --intended` would write; null for removed behavior. */
  proposed: z.strictObject({ text: line, example: line.optional() }).nullable(),
  time: TimeSchema.nullable(),
  /** The model that reported the change and worded `proposed`. Absent in a dispute recorded before this was kept. */
  model: line.nullable().optional(),
});

/** A finding `resolve --dismiss` settled, kept so the same change does not raise it again. */
export const DismissalSchema = z.strictObject({
  reason: line,
  commit: CommitSchema,
  path: RelativePathSchema,
  /** Digest of the change that was dismissed; see `changeDigest`. */
  change_digest: DigestSchema,
  time: TimeSchema.nullable(),
});

/** A citation into a locally stored session: IDs and offsets, never its text (CAP-04). */
export const SessionCitationSchema = z.strictObject({
  session: line,
  event: line,
  /** Half-open UTF-8 byte offsets into the stored redacted event text. */
  bytes: z.tuple([z.int().min(0), z.int().min(0)]).refine(([a, b]) => a < b, { error: "must be a nonempty half-open range" }),
  use: z.enum(["confirmation", "rationale", "context"]),
});

export const ORIGINS = ["document", "sync", "session", "hand"] as const;

/**
 * How a rule was entered when nobody typed it into the Markdown and no run
 * read it from code: the audit trail of a requirement added on a person's
 * behalf. The tool cannot tell an agent acting on instruction from one acting
 * on its own, so this record is what a person checks later.
 *
 * - `cli`: a person ran `speckeeper add`.
 * - `agent`: a coding agent called a tool of `speckeeper mcp`. `tool` names it.
 * - `import`: `speckeeper copy` carried the rule over from another project;
 *   `from` says which, at which commit, and the label it had there.
 *
 * Such a rule is a human decision, so its `origin` is `hand` (DOC-07).
 */
export const ENTRY_KINDS = ["cli", "agent", "import"] as const;
export const EntrySchema = z.strictObject({
  via: z.enum(ENTRY_KINDS),
  /** The command or tool that wrote it, such as `add`, `mcp.add_requirement` or `copy`. */
  tool: line,
  time: TimeSchema,
  /** The client that called the tool, as it named itself. Not verified. */
  client: line.optional(),
  /** Why, in the caller's words. */
  note: line.optional(),
  from: z
    .strictObject({
      /** The source project's ID, never its path (PRV-04). */
      project: line,
      commit: CommitSchema,
      label: z.enum(["confirmed", "observed", "disputed"]),
    })
    .optional(),
});

/**
 * Who cited the code a rule is implemented by, and whether that code was
 * committed. Information only: a rule's status is worked out from `sources`
 * and `tests`, never from this.
 */
export const ImplementationSchema = z.strictObject({
  /** HEAD, when every cited file was committed and unchanged there; null when cited code was only in the working tree. */
  commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, { error: "must be a full commit ID" }).nullable(),
  by: z.enum(["person", "agent", "sync"]),
  /** The command or tool, such as `implement`, `mcp.mark_implemented` or `sync`. */
  tool: line,
  time: TimeSchema,
  client: line.optional(),
  note: line.optional(),
});

/**
 * What a rule's present wording took the place of (PLAN-01): the wording
 * before, and the code and tests that wording cited, which is how the rule
 * is implemented today. Written when a rule in force is reworded at a
 * person's request; the rule itself then cites nothing, so it is
 * unimplemented until the new wording is cited.
 */
export const ReplacedSchema = z.strictObject({
  /** The ID the old wording had: another ID when it was superseded, the rule's own when it was reworded in place. */
  id: LocalIdSchema,
  /** The wording before; null when it was reworded in a file and the old words are not known. */
  text: line.nullable(),
  sources: z.array(SourceReferenceSchema),
  tests: z.array(TestReferenceSchema),
  time: TimeSchema,
});

export const CHECK_RESULTS = ["still-checks", "no-longer", "cannot-tell"] as const;

/**
 * What a rule and one of its tests were when they were last compared, and
 * what came of it (CHECK-01, CHECK-04). Digests and a day, so that it is the
 * same in every clone, and any later change to either shows without a model.
 * It says whether the test still checks the rule by reading, never whether
 * the test passes. An entry for a test the rule no longer names is ignored.
 */
export const TestCheckSchema = z.strictObject({
  path: RelativePathSchema,
  name: line,
  /** Digest of the rule's text. */
  rule: DigestSchema,
  /** Digest of its examples; see `examplesDigest`. */
  examples: DigestSchema,
  /** Digest of the test's own lines, or of its whole file when they cannot be told apart; see `testBlock`. */
  test: DigestSchema,
  /** The day it was compared, in UTC. */
  day: z.iso.date({ error: "must be a day such as 2026-01-31" }),
  /** The model that compared them. */
  model: line,
  result: z.enum(CHECK_RESULTS),
  /** Only for a result that waits for a person: why, and test lines that show it. */
  reason: line.optional(),
  quotes: z.array(z.strictObject({ lines: LineRangeSchema, quote: z.string().min(1) })).optional(),
  /** Digest of the test when it last checked the rule, by a comparison or by a person's word: what to show as before. */
  agreed: DigestSchema.optional(),
  /** A person's word that the finding does not matter. It holds until the rule or the test changes. */
  dismissed: z.strictObject({ reason: line, day: z.iso.date() }).optional(),
});

/** Provenance of one rule. */
export const RuleEvidenceSchema = z.strictObject({
  origin: z.enum(ORIGINS),
  /** The commit the rule was read from. */
  commit: CommitSchema,
  time: TimeSchema.nullable(),
  /** The model that wrote the text; null for a person. */
  model: line.nullable(),
  /** Digest of the rule text as written; see `digestText`. */
  digest: DigestSchema,
  sources: z.array(SourceReferenceSchema),
  tests: z.array(TestReferenceSchema),
  /** Why a person should decide on this rule (NEW-06). */
  confirm_hint: line.optional(),
  dispute: DisputeSchema.optional(),
  dismissed: z.array(DismissalSchema).optional(),
  sessions: z.array(SessionCitationSchema).optional(),
  entered: EntrySchema.optional(),
  implemented: ImplementationSchema.optional(),
  replaces: ReplacedSchema.optional(),
  /** The last comparison of the rule with each of its tests. A test with none was never checked (CHECK-07). */
  checks: z.array(TestCheckSchema).optional(),
});

/**
 * A rule a person removed while the code it cited was still there (PLAN-03):
 * code to remove. It stays until its quotes are gone from the code or the
 * person dismisses it.
 */
export const RemovedRuleSchema = z.strictObject({
  id: LocalIdSchema,
  /** The rule's wording; null when it was deleted from a file and the words are not known. */
  text: line.nullable(),
  sources: z.array(SourceReferenceSchema).min(1),
  tests: z.array(TestReferenceSchema),
  /** The tags the rule had, so that it is still found by them. */
  tags: z.record(z.string(), z.array(z.string())).optional(),
  time: TimeSchema,
  /** `cli` or `agent`, and the command or tool, as in `entered`. */
  via: z.enum(["cli", "agent"]),
  tool: line,
  client: line.optional(),
  note: line.optional(),
});

/** A rule a person rejected, not proposed again while the cited lines are unchanged (DOC-11). */
export const RejectedRuleSchema = z.strictObject({
  /** The ID it had, never to be used again; null when it never had one. */
  id: LocalIdSchema.nullable(),
  digest: DigestSchema,
  sources: z.array(z.strictObject({ path: RelativePathSchema, lines: LineRangeSchema, digest: DigestSchema })),
  reason: line.optional(),
  time: TimeSchema.nullable(),
});

const SlugSchema = z.string().regex(SLUG_PATTERN, { error: "must match ^[a-z][a-z0-9_-]*$" });

/**
 * The code that shows one entry of the domain model (ONT-02): lines and a
 * quote, checked against the files like a rule's citations. Nothing else is
 * kept: an entry has no label, no confirmation and no approval to wait for.
 */
export const DomainEntryEvidenceSchema = z.strictObject({
  /** The commit the lines were read at. */
  commit: CommitSchema,
  time: TimeSchema.nullable(),
  sources: z.array(SourceReferenceSchema).min(1),
});

/** Code citations of a domain document's `Model`, by the slug of the concept or transition. */
export const DomainEvidenceSchema = z.strictObject({
  concepts: z.record(SlugSchema, DomainEntryEvidenceSchema).default({}),
  transitions: z.record(SlugSchema, DomainEntryEvidenceSchema).default({}),
});

export const EvidenceFileSchema = z.strictObject({
  schema: z.literal(EVIDENCE_SCHEMA_VERSION, { error: `must be ${EVIDENCE_SCHEMA_VERSION}` }),
  document: z.string().regex(DOCUMENT_ID_PATTERN, { error: "must be a document ID" }),
  rules: z.record(LocalIdSchema, RuleEvidenceSchema),
  rejected: z.array(RejectedRuleSchema).default([]),
  removed: z.array(RemovedRuleSchema).optional(),
  /**
   * IDs the document has used and its text no longer shows: of a rule that was
   * moved to another document, deleted from the file, or that the document had
   * when it was removed. They are never allocated again (DOC-03).
   */
  spent: z.array(LocalIdSchema).optional(),
  /** Only in the evidence of a document of kind `domain`: the code its concepts and transitions cite (ONT-02). */
  domain: DomainEvidenceSchema.optional(),
});

export type SourceReference = z.infer<typeof SourceReferenceSchema>;
export type TestReference = z.infer<typeof TestReferenceSchema>;
export type Dispute = z.infer<typeof DisputeSchema>;
export type Dismissal = z.infer<typeof DismissalSchema>;
export type SessionCitation = z.infer<typeof SessionCitationSchema>;
export type Origin = (typeof ORIGINS)[number];
export type Entry = z.infer<typeof EntrySchema>;
export type Implementation = z.infer<typeof ImplementationSchema>;
export type RuleEvidence = z.infer<typeof RuleEvidenceSchema>;
export type TestCheck = z.infer<typeof TestCheckSchema>;
export type CheckResult = (typeof CHECK_RESULTS)[number];
export type Replaced = z.infer<typeof ReplacedSchema>;
export type RemovedRule = z.infer<typeof RemovedRuleSchema>;
export type RejectedRule = z.infer<typeof RejectedRuleSchema>;
export type DomainEntryEvidence = z.infer<typeof DomainEntryEvidenceSchema>;
export type DomainEvidence = z.infer<typeof DomainEvidenceSchema>;
export type EvidenceFile = z.infer<typeof EvidenceFileSchema>;
