import { z } from "zod";
import { ProjectSizeSchema } from "../documents/sizes.ts";
import { DisputeSchema, ORIGINS, SourceReferenceSchema, TestReferenceSchema } from "../evidence/index.ts";
import { REVIEW_MODES } from "../project/index.ts";

/**
 * What asks for a decision, and the state of the spec around it (REV-01,
 * REV-02, REV-08). `speckeeper status --json` prints this model and the
 * workspace inbox returns the same one, field for field.
 */

/** A rule in force, with everything an inbox item shows about it (UI-03). */
const ruleFields = {
  /** `combat.weapons#LASER-01` */
  address: z.string(),
  documentId: z.string(),
  ruleId: z.string(),
  /** The spec file, relative to the project root, and the rule's line in it. */
  path: z.string(),
  line: z.int().min(1),
  label: z.enum(["confirmed", "observed", "disputed"]),
  /** Send it back as `expectText` with an action, so that it applies to the words the person saw. */
  text: z.string(),
  examples: z.array(z.string()),
  /** See `ruleProvenance`. */
  provenance: z.enum(["recorded", "hand", "hand-edited", "stale"]),
  /** Null when no evidence is recorded. */
  evidence: z
    .strictObject({
      origin: z.enum(ORIGINS),
      /** The commit the behavior was read from, or "unknown". */
      commit: z.string(),
      time: z.string().nullable(),
      model: z.string().nullable(),
      sources: z.array(SourceReferenceSchema),
      /** Pointers to covering tests. Whether they pass is not known here (REV-05). */
      tests: z.array(TestReferenceSchema),
    })
    .nullable(),
};
export const ReviewRuleSchema = z.strictObject(ruleFields);

/** A rule marked `{disputed}`: open, or settled as a known regression. */
export const DisputedRuleSchema = z.strictObject({
  ...ruleFields,
  /** What contradicts the rule. Null when it is marked but nothing is recorded, as after a hand edit or lost evidence. */
  dispute: z
    .strictObject({
      kind: DisputeSchema.shape.kind,
      commit: z.string(),
      path: z.string(),
      hunk: z.string(),
      before: z.string(),
      after: z.string(),
      time: z.string().nullable(),
      sources: z.array(SourceReferenceSchema),
      tests: z.array(TestReferenceSchema),
      /** What `--intended` would write; null when the behavior was removed. */
      proposed: z
        .strictObject({
          /** The address the replacement would get; null when the disputed rule has no number to count on from. */
          address: z.string().nullable(),
          text: z.string(),
          example: z.string().nullable(),
        })
        .nullable(),
    })
    .nullable(),
  /** The three ways to settle it (GIT-06). */
  commands: z.strictObject({ regression: z.string(), intended: z.string(), dismiss: z.string() }),
});

/** Why a rule is worth a look, strongest first (NEW-06). */
export const CONFIRM_SIGNALS = ["likely-decision", "untested", "public-interface"] as const;

export const ConfirmCandidateSchema = z.strictObject({
  ...ruleFields,
  reason: z.string(),
  signals: z.array(z.enum(CONFIRM_SIGNALS)).min(1),
});

const counts = {
  confirmed: z.int().min(0),
  observed: z.int().min(0),
  /** Open disputes and known regressions. */
  disputed: z.int().min(0),
  /** Observed rules waiting for a person: all of them in review mode `all`, otherwise zero. */
  awaitingReview: z.int().min(0),
};

export const ReviewModelSchema = z.strictObject({
  /** From project.toml; null when the project has none. */
  projectId: z.string().nullable(),
  specRoot: z.string(),
  reviewMode: z.enum(REVIEW_MODES),
  /** Open disputes. */
  disputes: z.array(DisputedRuleSchema),
  /** Rules kept over the code with `resolve --regression`. */
  regressions: z.array(DisputedRuleSchema),
  /** At most ten, most worth a decision first. */
  worthConfirming: z.array(ConfirmCandidateSchema),
  /** Every observed rule in review mode `all`; empty in `exceptions`. */
  awaitingReview: z.array(ReviewRuleSchema),
  /** Every document, by path. */
  documents: z.array(z.strictObject({ path: z.string(), id: z.string().nullable(), title: z.string().nullable(), rules: z.strictObject(counts) })),
  totals: z.strictObject({ documents: z.int().min(0), rules: z.strictObject(counts) }),
  /** Observed rules a person reworded. No run rewrites them (DOC-08). */
  handEdited: z.array(ReviewRuleSchema),
  /** Code no document covers. Null until sync has looked. */
  uncoveredPaths: z.array(z.string()).nullable(),
  /** Null when sync has never run. */
  lastSyncedCommit: z.string().nullable(),
  /** Errors that may keep rules out of the lists above. `check` explains them. */
  problems: z.array(z.strictObject({ path: z.string(), line: z.int().min(1), message: z.string() })),
  /** How large the specification is, per document and in all; its tokens are estimates (SIZE-01). */
  sizes: ProjectSizeSchema,
});

export type ReviewRule = z.infer<typeof ReviewRuleSchema>;
export type DisputedRule = z.infer<typeof DisputedRuleSchema>;
export type ConfirmCandidate = z.infer<typeof ConfirmCandidateSchema>;
export type ConfirmSignal = (typeof CONFIRM_SIGNALS)[number];
export type ReviewModel = z.infer<typeof ReviewModelSchema>;
