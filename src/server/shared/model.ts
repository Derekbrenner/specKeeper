/**
 * The workspace's wire model: every response of the server's API, as Zod
 * schemas. The server validates what it sends against them and the browser
 * validates what it receives, so the two cannot drift apart.
 *
 * This module is imported by Node (erasable TypeScript, `.ts` imports) and by
 * Vite. It must import nothing but `zod` and the run record's schema
 * (src/runs/schema.ts, which itself imports only `zod`): no Node built-ins,
 * no DOM.
 *
 * Text from spec files never travels as HTML. It travels as `RichBlock` and
 * `RichInline` nodes (a closed set), which the browser draws as elements, so
 * markup in a spec file can only ever appear as text (PRV-05).
 *
 * Parts marked RESERVED belong to later build steps. Their shapes are fixed
 * here so the reader can leave room for them; their values are null (meaning
 * "not built yet", never "empty") until the step that fills them.
 */
import { z } from "zod";
import { ProjectSizeSchema, SpecSizeSchema } from "../../documents/sizes.ts";
import { OutboundPreviewSchema, RULE_CHANGES, RUN_TRIGGERS, RunDetailSchema, RunIdSchema, RunOutcomeSchema, RunSummarySchema } from "../../runs/schema.ts";

export const MODEL_VERSION = 1;

// ---------------------------------------------------------------------------
// Labels

export const RULE_LABELS = ["confirmed", "observed", "disputed", "superseded", "retired", "unknown"] as const;
export const RuleLabelSchema = z.enum(RULE_LABELS);
export type RuleLabel = z.infer<typeof RuleLabelSchema>;

/** The labels a rule under Requirements can carry and the reader totals. */
export const ACTIVE_LABELS = ["confirmed", "observed", "disputed"] as const satisfies readonly RuleLabel[];

export const LabelCountsSchema = z.object({
  confirmed: z.int().min(0),
  observed: z.int().min(0),
  disputed: z.int().min(0),
  superseded: z.int().min(0),
  retired: z.int().min(0),
  unknown: z.int().min(0),
});
export type LabelCounts = z.infer<typeof LabelCountsSchema>;

// ---------------------------------------------------------------------------
// Rich text: Markdown from a spec file as a closed set of nodes.

/** A resolved reference to a rule or document of this project, or a mention of a concept or actor of its domain model. */
export const RichRefSchema = z.object({
  t: z.literal("ref"),
  /**
   * `missing-rule`: the document exists and the rule does not. `concept` and `actor`: the text names an entry of the
   * `Model` YAML (ONT-03); `docKey` is then the domain document and `slug` the entry, whose page is the `concept` route.
   */
  kind: z.enum(["rule", "document", "missing-rule", "concept", "actor"]),
  docKey: z.string(),
  ruleKey: z.string().nullable(),
  /** The text as written, e.g. `keeper.document#NEW-04`; for `[[Name]]` the name without its brackets. */
  text: z.string(),
  /** Title of the target document; for a concept or actor, what it is and its canonical name. */
  title: z.string(),
  /** Only for `concept` and `actor`: the entry's slug in the model. */
  slug: z.string().optional(),
});
export type RichRef = z.infer<typeof RichRefSchema>;

export const RichTextSchema = z.object({ t: z.literal("text"), v: z.string() });

export type RichInline =
  | z.infer<typeof RichTextSchema>
  | RichRef
  | { t: "code"; c: (z.infer<typeof RichTextSchema> | RichRef)[] }
  | { t: "em" | "strong" | "del"; c: RichInline[] }
  /** `url` is http, https or mailto; anything else arrives as `dead`. */
  | { t: "link"; url: string; title: string | null; c: RichInline[] }
  /** A link the reader will not follow (javascript:, a file that is not a spec). */
  | { t: "dead"; url: string; c: RichInline[] }
  /** Raw HTML or an image from the source, shown as text and never interpreted. */
  | { t: "raw"; v: string }
  | { t: "break" };

export const RichInlineSchema: z.ZodType<RichInline> = z.lazy(() =>
  z.discriminatedUnion("t", [
    RichTextSchema,
    RichRefSchema,
    z.object({ t: z.literal("code"), c: z.array(z.discriminatedUnion("t", [RichTextSchema, RichRefSchema])) }),
    z.object({ t: z.enum(["em", "strong", "del"]), c: z.array(RichInlineSchema) }),
    z.object({
      t: z.literal("link"),
      url: z.string().regex(/^(?:https?:\/\/|mailto:)/i),
      title: z.string().nullable(),
      c: z.array(RichInlineSchema),
    }),
    z.object({ t: z.literal("dead"), url: z.string(), c: z.array(RichInlineSchema) }),
    z.object({ t: z.literal("raw"), v: z.string() }),
    z.object({ t: z.literal("break") }),
  ]),
);

export type RichBlock =
  | { t: "p"; c: RichInline[] }
  | { t: "heading"; depth: number; c: RichInline[] }
  | { t: "pre"; lang: string | null; v: string }
  | { t: "quote"; c: RichBlock[] }
  | { t: "list"; ordered: boolean; start: number | null; items: RichBlock[][] }
  | { t: "table"; head: RichInline[][]; rows: RichInline[][][] }
  | { t: "hr" };

export const RichBlockSchema: z.ZodType<RichBlock> = z.lazy(() =>
  z.discriminatedUnion("t", [
    z.object({ t: z.literal("p"), c: z.array(RichInlineSchema) }),
    z.object({ t: z.literal("heading"), depth: z.int().min(1).max(6), c: z.array(RichInlineSchema) }),
    z.object({ t: z.literal("pre"), lang: z.string().nullable(), v: z.string() }),
    z.object({ t: z.literal("quote"), c: z.array(RichBlockSchema) }),
    z.object({
      t: z.literal("list"),
      ordered: z.boolean(),
      start: z.int().nullable(),
      items: z.array(z.array(RichBlockSchema)),
    }),
    z.object({
      t: z.literal("table"),
      head: z.array(z.array(RichInlineSchema)),
      rows: z.array(z.array(z.array(RichInlineSchema))),
    }),
    z.object({ t: z.literal("hr") }),
  ]),
);

/** A rule or example is usually one paragraph; anything else is kept as blocks. */
export const RichSchema = z.array(RichBlockSchema);
export type Rich = RichBlock[];

// ---------------------------------------------------------------------------
// Diagnostics and references

export const DiagnosticSchema = z.object({
  severity: z.enum(["error", "note"]),
  code: z.string(),
  message: z.string(),
  /** Relative to the project root, forward slashes. */
  path: z.string(),
  line: z.int().min(1),
  column: z.int().min(1),
  /** The document the diagnostic belongs to; null for project-level ones. */
  docKey: z.string().nullable(),
  /** The rule whose lines hold the problem, when there is one. */
  ruleKey: z.string().nullable(),
  blocksWrites: z.boolean(),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

/** A pointer between rules or documents: a mention, a backlink, a successor. */
export const MentionSchema = z.object({
  docKey: z.string(),
  ruleKey: z.string().nullable(),
  /** An address, or a document ID with the section the mention is in. */
  text: z.string(),
  /** Title of the document on the other end. */
  title: z.string(),
});
export type Mention = z.infer<typeof MentionSchema>;

export const DocumentLinkSchema = z.object({
  rel: z.string(),
  /** The other document's ID as written. */
  target: z.string(),
  title: z.string().nullable(),
  /** Null when the target is not a document of this project. */
  docKey: z.string().nullable(),
});
export type DocumentLink = z.infer<typeof DocumentLinkSchema>;

// ---------------------------------------------------------------------------
// Evidence and disputes per rule (steps 4 and 5), from the evidence file, and
// the runs that touched the rule (step 6), from the run records.
// Shapes follow DOC-07, REV-02, UI-03, UI-05 and UI-07.

/**
 * Lines of a cited file (UI-03). Source code is untrusted text: it travels as
 * plain strings and the browser draws it as text, never as markup (PRV-05).
 */
export const SourceExcerptSchema = z.object({
  /** The file line number of `lines[0]`. */
  startLine: z.int().min(1),
  lines: z.array(z.string()),
  /** File line numbers, within the excerpt, of the lines that hold the quote. Empty when the quote is not found there. */
  quoteLines: z.array(z.int()),
  /** `commit`: read from the cited commit. `working-tree`: that commit is not available, and the quote is still in the file as it is now. */
  readFrom: z.enum(["commit", "working-tree"]),
  /** True when the range or a line was too long to send whole. */
  truncated: z.boolean(),
});
export type SourceExcerpt = z.infer<typeof SourceExcerptSchema>;

/** One cited source range of a rule. */
export const SourceCitationSchema = z.object({
  path: z.string(),
  startLine: z.int().min(1),
  endLine: z.int().min(1),
  quote: z.string().nullable(),
  /** Null when the lines cannot be read: gone, changed, excluded, ignored or purged (PRV-01, PRV-04). */
  excerpt: SourceExcerptSchema.nullable(),
});
export type SourceCitation = z.infer<typeof SourceCitationSchema>;

/** A pointer to a covering test, never a claim that it passes (REV-05). */
export const TestPointerSchema = z.object({ path: z.string().nullable(), name: z.string() });
export type TestPointer = z.infer<typeof TestPointerSchema>;

/** Provenance of one rule from `.speckeeper/evidence/<document id>.json`. */
export const RuleEvidenceSchema = z.object({
  origin: z.enum(["document", "sync", "session", "hand"]),
  /** The commit the rule was read from; null when unknown. */
  commit: z.string().nullable(),
  time: z.string().nullable(),
  model: z.string().nullable(),
  sources: z.array(SourceCitationSchema),
  tests: z.array(TestPointerSchema),
  /** Why a person should decide on this rule (NEW-06). */
  confirmHint: z.string().nullable(),
  /**
   * What the entry says about the rule's present text. `recorded`: the tool
   * wrote this text. `hand`: a person did. `hand-edited`: an observed rule
   * reworded since the tool wrote it (DOC-08). `stale`: a confirmed, disputed
   * or archived rule whose entry is of an earlier wording.
   */
  provenance: z.enum(["recorded", "hand", "hand-edited", "stale"]),
  /** `provenance === "hand-edited"`. */
  handEdited: z.boolean(),
  /** The newest run recorded as adding or rewriting the rule; null when no such record exists (never run, or purged). */
  runId: z.string().nullable(),
});
export type RuleEvidence = z.infer<typeof RuleEvidenceSchema>;

/** Why a rule is disputed, or a known regression (REV-02, UI-03). */
export const RuleDisputeSchema = z.object({
  status: z.enum(["open", "regression"]),
  kind: z.enum(["changed", "removed"]),
  before: z.string(),
  after: z.string(),
  commit: z.string().nullable(),
  path: z.string().nullable(),
  hunk: z.string().nullable(),
  /** The replacement `resolve --intended` would write, and the address it would get; null for removed behavior. */
  proposed: z.object({ address: z.string().nullable(), text: z.string(), example: z.string().nullable() }).nullable(),
  /** The newest run recorded as raising a dispute on the rule; null when no such record exists. */
  runId: z.string().nullable(),
});
export type RuleDispute = z.infer<typeof RuleDisputeSchema>;

/**
 * One run's effect on one rule, for the rule's history (UI-07). The run's own
 * fields are those of its record (src/runs/schema.ts), so a rule's history and
 * the activity view cannot disagree.
 */
export const RuleRunSchema = z.object({
  runId: RunIdSchema,
  command: z.string(),
  trigger: z.enum(RUN_TRIGGERS),
  startedAt: z.string(),
  outcome: RunOutcomeSchema,
  change: z.enum(RULE_CHANGES),
  /** The other rule of a `superseded`, `replacement` or `allocated` change. */
  other: z.string().nullable(),
  /**
   * True when the run stopped in the middle of the write that held this
   * change (its record's `pendingWrite`): the change may or may not be on disk.
   */
  uncertain: z.boolean(),
});
export type RuleRun = z.infer<typeof RuleRunSchema>;

// ---------------------------------------------------------------------------
// Requirements: every rule in force with its implementation status beside its
// trust label. The same shapes `speckeeper requirements --json` prints
// (src/requirements/model.ts), written with nothing but `zod`.
//
// Status is a second axis and an open set: a tag is a string, and a page
// shows a tag it does not know as that string. A named test is a pointer:
// `found` says that the test exists, never that it passes (REV-05).

export const CITATION_STATES = ["found", "moved", "missing", "unread", "unchecked"] as const;
const lineRange = z.tuple([z.int().min(1), z.int().min(1)]);
export const TagsSchema = z.record(z.string(), z.array(z.string()));
export type Tags = z.infer<typeof TagsSchema>;

export const CitedCodeSchema = z.object({
  path: z.string(),
  lines: lineRange,
  quote: z.string().nullable(),
  /** `moved`: the quote is in the file at other lines (`now`). `missing`: the file or the quote is gone. `unread`: the file may not be read. */
  state: z.enum(CITATION_STATES),
  now: lineRange.nullable(),
});
export type CitedCode = z.infer<typeof CitedCodeSchema>;

export const CitedTestSchema = z.object({ path: z.string(), name: z.string(), state: z.enum(["found", "missing", "unread", "unchecked"]) });
export type CitedTest = z.infer<typeof CitedTestSchema>;

/** A citation into a locally stored session: IDs and offsets and whether the text is on this machine. Never the text (PRV-04). */
export const CitedSessionSchema = z.object({
  session: z.string(),
  event: z.string(),
  bytes: z.tuple([z.int().min(0), z.int().min(0)]),
  use: z.enum(["confirmation", "rationale", "context"]),
  state: z.enum(["available", "unavailable", "unchecked"]),
  reason: z.string().nullable(),
});
export type CitedSession = z.infer<typeof CitedSessionSchema>;

/** How a rule was entered when a tool added it for a person: `speckeeper add`, an agent's tool call, or a copy from another project. */
export const EnteredSchema = z.object({
  via: z.enum(["cli", "agent", "import"]),
  tool: z.string(),
  time: z.string(),
  client: z.string().optional(),
  note: z.string().optional(),
  from: z.object({ project: z.string(), commit: z.string(), label: z.enum(["confirmed", "observed", "disputed"]) }).optional(),
});
export type Entered = z.infer<typeof EnteredSchema>;

/** Who cited the code, and whether it was committed then. */
export const ImplementedSchema = z.object({
  commit: z.string().nullable(),
  by: z.enum(["person", "agent", "sync"]),
  tool: z.string(),
  time: z.string(),
  client: z.string().optional(),
  note: z.string().optional(),
});
export type Implemented = z.infer<typeof ImplementedSchema>;

/** The wording a rule's present wording replaced, and the code that wording cited: how the rule is implemented today. */
export const ReplacedWordingSchema = z.object({
  address: z.string(),
  text: z.string().nullable(),
  code: z.array(CitedCodeSchema),
  tests: z.array(CitedTestSchema),
  time: z.string(),
});

/** A rule a person removed while the code it cited is still there: code to remove. */
export const RemovedRequirementSchema = z.object({
  address: z.string(),
  documentId: z.string(),
  ruleId: z.string(),
  path: z.string(),
  text: z.string().nullable(),
  tags: TagsSchema,
  code: z.array(CitedCodeSchema),
  tests: z.array(CitedTestSchema),
  removed: z.object({ time: z.string(), via: z.enum(["cli", "agent"]), tool: z.string(), client: z.string().optional(), note: z.string().optional() }),
});
export type RemovedRequirement = z.infer<typeof RemovedRequirementSchema>;

export const RequirementSchema = z.object({
  address: z.string(),
  documentId: z.string(),
  ruleId: z.string(),
  path: z.string(),
  line: z.int().min(1),
  /** The trust label, as written in the Markdown. */
  label: z.enum(["confirmed", "observed", "disputed"]),
  /** The implementation status: a tag of `statuses`, or one this page does not know yet. */
  status: z.string(),
  text: z.string(),
  examples: z.array(z.string()),
  tags: TagsSchema,
  /** hand, document, sync, session, agent, import; an open set. */
  origin: z.string(),
  entered: EnteredSchema.nullable(),
  code: z.array(CitedCodeSchema),
  tests: z.array(CitedTestSchema),
  implemented: ImplementedSchema.nullable(),
  /** The commit the citations were read from; "unknown" for the working tree; null with no evidence. */
  commit: z.string().nullable(),
  sessions: z.array(CitedSessionSchema),
  /** Why the status is what it is, when that needs saying. */
  notes: z.array(z.string()),
  /** Implemented on someone's word: marked without citing code. `implemented` says who and when. */
  marked: z.boolean(),
  /** For an unimplemented rule: new, or changed (reworded since it was built). Null for any other status. */
  change: z.enum(["new", "changed"]).nullable(),
  replaces: ReplacedWordingSchema.nullable(),
});
export type Requirement = z.infer<typeof RequirementSchema>;

const countsByTag = z.record(z.string(), z.int().min(0));

export const TagDimensionSchema = z.object({
  key: z.string(),
  declared: z.boolean(),
  description: z.string().nullable(),
  restricted: z.boolean(),
  values: z.array(z.object({ value: z.string(), declared: z.boolean(), rules: z.int().min(0) })),
  tagged: z.int().min(0),
  untagged: z.int().min(0),
});
export type TagDimension = z.infer<typeof TagDimensionSchema>;

export const StatusTagSchema = z.object({ tag: z.string(), meaning: z.string() });

/** What `loadRequirements` returns, field for field. */
export const RequirementsModelSchema = z.object({
  projectId: z.string().nullable(),
  /** True when cited files were read, so `stale` and moved citations are known. */
  checked: z.boolean(),
  statuses: z.array(StatusTagSchema),
  /** Over every rule in force, whatever the filter. */
  counts: z.object({ total: z.int().min(0), status: countsByTag, label: countsByTag, origin: countsByTag }),
  dimensions: z.array(TagDimensionSchema),
  matched: z.int().min(0),
  requirements: z.array(RequirementSchema),
  /** Removed rules whose cited code is still there, that match the filter. */
  toRemove: z.array(RemovedRequirementSchema),
  notes: z.array(z.string()),
});
export type RequirementsModel = z.infer<typeof RequirementsModelSchema>;

const groupCounts = { rules: z.int().min(0), status: countsByTag, label: countsByTag };
/** Counts per value of one tag dimension (`speckeeper requirements --group-by`). A rule with several values is counted under each. */
export const RequirementGroupsSchema = z.object({
  dimension: z.string(),
  total: z.object(groupCounts),
  multiValued: z.int().min(0),
  sumOfGroups: z.int().min(0),
  /** `value` null: the rules with no value in the dimension. Always there, always last. */
  groups: z.array(z.object({ value: z.string().nullable(), declared: z.boolean(), ...groupCounts })),
});
export type RequirementGroups = z.infer<typeof RequirementGroupsSchema>;

/**
 * A rule's implementation, as the reader shows it beside the label: the
 * requirement without what the rule itself already says, and the status in words.
 */
export const ImplementationSchema = RequirementSchema.pick({ status: true, tags: true, origin: true, entered: true, code: true, tests: true, implemented: true, commit: true, sessions: true, notes: true }).extend({
  /** The status in words, such as "implemented, test created (not run)". Never a claim that a test passes. */
  phrase: z.string(),
});
export type Implementation = z.infer<typeof ImplementationSchema>;

/** The status tags there are, each with what it means and how it reads beside a rule. */
export const StatusInfoSchema = z.object({ tag: z.string(), meaning: z.string(), phrase: z.string() });
export type StatusInfo = z.infer<typeof StatusInfoSchema>;

// ---------------------------------------------------------------------------
// Rules and documents

/** A concept or an actor of the domain model, by its slug and canonical name. Its page is the `concept` route. */
export const DomainEntryRefSchema = z.object({ type: z.enum(["concept", "actor"]), slug: z.string(), name: z.string() });
export type DomainEntryRef = z.infer<typeof DomainEntryRefSchema>;

/** How a rule is tied to the domain model (ONT-03). Read from the `Model` YAML and the rule's own words; nothing is inferred. */
export const RuleDomainSchema = z.object({
  /** Concepts that name the rule under `invariants`: it carries an Invariant badge. */
  invariantOf: z.array(DomainEntryRefSchema),
  /** Transitions that name the rule under `rules`, each with the concept it changes: it carries a Transition badge. */
  transitionOf: z.array(z.object({ slug: z.string(), concept: DomainEntryRefSchema })),
  /** Concepts and actors the rule's text or examples mention, in the order they first occur. */
  mentions: z.array(DomainEntryRefSchema),
});
export type RuleDomain = z.infer<typeof RuleDomainSchema>;

export const ExampleSchema = z.object({
  text: z.string(),
  rich: RichSchema,
  line: z.int().min(1),
});
export type Example = z.infer<typeof ExampleSchema>;

export const RuleSchema = z.object({
  /** Unique within the document: the ID, or the ID with its line when duplicated or missing. */
  key: z.string(),
  id: z.string().nullable(),
  /** `doc#ID`; null when the document or the rule has no usable ID. */
  address: z.string().nullable(),
  label: RuleLabelSchema,
  /** The marker as written between braces; null for a confirmed rule. */
  marker: z.string().nullable(),
  /** `history` for archived rules under History. */
  section: z.enum(["requirements", "history"]),
  /** The sub-section of Requirements the rule stands in, by its heading (UI-18). Null above the first heading and under History. */
  subsection: z.string().nullable(),
  /** For `{superseded ID}`: the rule that took this one's place. */
  supersededBy: z.object({ id: z.string(), ruleKey: z.string().nullable() }).nullable(),
  /** Archived rules this rule replaced. */
  supersedes: z.array(z.object({ id: z.string(), ruleKey: z.string() })),
  /** The rule text as written, Markdown included. */
  text: z.string(),
  rich: RichSchema,
  /** Source file, relative to the project root, and the rule's lines in it. */
  path: z.string(),
  line: z.int().min(1),
  endLine: z.int().min(1),
  examples: z.array(ExampleSchema),
  /** Rules and documents this rule's text or examples mention. */
  mentions: z.array(MentionSchema),
  /** Backlinks: rules and sections elsewhere that mention this rule. */
  mentionedBy: z.array(MentionSchema),
  diagnostics: z.array(DiagnosticSchema),
  /** From the evidence file. Null: no evidence is recorded for the rule, which is then taken as written by hand (DOC-07). */
  evidence: RuleEvidenceSchema.nullable(),
  /** Dispute details from the evidence file. Null: the rule is not disputed, or nothing is recorded about why. */
  dispute: RuleDisputeSchema.nullable(),
  /** Runs that touched the rule, newest first, as far as their records still exist. Null: the run records could not be read. */
  runs: z.array(RuleRunSchema).nullable(),
  /**
   * Implementation status and what is behind it, for a rule in force. Null
   * for an archived rule, one without a usable address, and when the evidence
   * or project.toml could not be read. A second axis beside `label`: it never
   * changes what the label says (REV-05).
   */
  implementation: ImplementationSchema.nullable(),
  /** Its place in the domain model. Null when the project has no readable `Model`. */
  domain: RuleDomainSchema.nullable(),
});
export type Rule = z.infer<typeof RuleSchema>;

/** A list item that cannot sit under a rule, such as an orphan example. */
export const LooseItemSchema = z.object({
  id: z.string().nullable(),
  section: z.enum(["examples", "history"]),
  text: z.string(),
  rich: RichSchema,
  line: z.int().min(1),
  diagnostics: z.array(DiagnosticSchema),
});
export type LooseItem = z.infer<typeof LooseItemSchema>;

export const SectionSchema = z.object({
  name: z.string(),
  rich: RichSchema,
  line: z.int().min(1),
});
export type Section = z.infer<typeof SectionSchema>;

/** A sub-section of Requirements as a document's contents list it: its `###` heading and how many rules stand under it (UI-18). */
export const SubSectionSummarySchema = z.object({
  /** The heading's text. Two sub-sections may share one; `line` tells them apart. */
  name: z.string(),
  line: z.int().min(1),
  rules: z.int().min(0),
});
export type SubSectionSummary = z.infer<typeof SubSectionSummarySchema>;

/** A sub-section with what the reader shows under its heading: its prose, then its rules. */
export const SubSectionSchema = SubSectionSummarySchema.extend({
  /** The prose between the heading and the first rule; null when there is none. */
  rich: RichSchema.nullable(),
  /** `Rule.key` of the rules under the heading, in file order. A rule of `Document.rules` in no sub-section stands above the first heading. */
  ruleKeys: z.array(z.string()),
});
export type SubSection = z.infer<typeof SubSectionSchema>;

export const DocumentSummarySchema = z.object({
  /** Unique in the project: the document ID when exactly one file has it, else `file:<path>`. */
  key: z.string(),
  id: z.string().nullable(),
  path: z.string(),
  folder: z.string(),
  /** The sub-sections of Requirements, in file order (UI-18). Empty for a document without any. */
  subsections: z.array(SubSectionSummarySchema),
  title: z.string(),
  kind: z.string().nullable(),
  status: z.string().nullable(),
  /**
   * `ok`: front matter read. `invalid`: shown as far as it could be read.
   * `unreadable`: only diagnostics exist for the file.
   */
  state: z.enum(["ok", "invalid", "unreadable"]),
  /** False when a diagnostic makes the tool treat the file as read-only (DOC-06). */
  writable: z.boolean(),
  counts: LabelCountsSchema,
  /** Its rules in force by implementation status tag; a tag with no rule is absent. Empty when status could not be worked out. */
  statusCounts: countsByTag,
  /** How large the file is, part by part; tokens are estimates (SIZE-01). All zero for a file that could not be read. */
  size: SpecSizeSchema,
  errors: z.int().min(0),
  notes: z.int().min(0),
});
export type DocumentSummary = z.infer<typeof DocumentSummarySchema>;

export const DocumentSchema = DocumentSummarySchema.extend({
  /** Globs of the code the document covers. */
  paths: z.array(z.string()),
  /** Front-matter links. */
  links: z.array(DocumentLinkSchema),
  /** Backlinks: documents whose front matter links here. */
  linkedFrom: z.array(DocumentLinkSchema),
  /** Backlinks: text elsewhere that mentions this document by ID. */
  mentionedBy: z.array(MentionSchema),
  /** Content between the front matter and the first section. */
  preamble: SectionSchema.nullable(),
  intent: SectionSchema.nullable(),
  /** Rules under Requirements, in file order. */
  rules: z.array(RuleSchema),
  /** The sub-sections of Requirements in file order, each with its prose and the rules under it (UI-18). */
  subsections: z.array(SubSectionSchema),
  /** Archived rules under History, in file order. */
  history: z.array(RuleSchema),
  loose: z.array(LooseItemSchema),
  /** Custom sections such as Rationale, in file order. */
  sections: z.array(SectionSchema),
  diagnostics: z.array(DiagnosticSchema),
});
export type Document = z.infer<typeof DocumentSchema>;

// ---------------------------------------------------------------------------
// Project summary

/** A rule shown outside its document: in needs attention and in search results. */
export const RuleRefSchema = z.object({
  docKey: z.string(),
  docTitle: z.string(),
  ruleKey: z.string(),
  id: z.string().nullable(),
  address: z.string().nullable(),
  label: RuleLabelSchema,
  section: z.enum(["requirements", "history"]),
  text: z.string(),
  rich: RichSchema,
  path: z.string(),
  line: z.int().min(1),
});
export type RuleRef = z.infer<typeof RuleRefSchema>;

// ---------------------------------------------------------------------------
// The domain model (ONT-01 to ONT-03): the `Model` YAML of the project's one
// document of kind `domain`, as the World view and a concept's page draw it.
// Every field comes from the YAML's structured entries, the evidence file and
// the rules as written. The model is agent-managed and checked mechanically:
// nothing here has a label of its own or waits for anybody.

/** A rule address as the model writes it, under a concept's `invariants` or a transition's `rules`. */
export const DomainPointerSchema = z.object({
  address: z.string(),
  /** `superseded`: the rule was reworded and `inForce` took its place. `missing`: no rule in force has the address. */
  state: z.enum(["in-force", "superseded", "missing"]),
  /** The address of the rule in force, a key of `Domain.rules`. Null for `missing`. */
  inForce: z.string().nullable(),
});
export type DomainPointer = z.infer<typeof DomainPointerSchema>;

/** Code cited for a concept or a transition: the lines as a rule's citation has them, and how they compare with the file now. */
export const DomainSourceSchema = SourceCitationSchema.extend({
  /** `moved`: the quote is in the file at other lines (`now`). `missing`: the file or the quote is gone. `unchecked`: nothing was compared. */
  state: z.enum(CITATION_STATES),
  now: lineRange.nullable(),
});
export type DomainSource = z.infer<typeof DomainSourceSchema>;

/** A stored state axis or a derived property, with its values in the order the model gives them. */
export const DomainAxisSchema = z.object({ name: z.string(), values: z.array(z.string()) });
export type DomainAxis = z.infer<typeof DomainAxisSchema>;

const namedSlug = z.object({ slug: z.string(), name: z.string() });

/**
 * The lifecycle of one stored state axis (ONT-02). `states` are the axis's
 * values in file order, the first being the one an instance starts in. An
 * arrow is one `from` value of a transition that names this axis, a `from`
 * and a `to`; nothing else is ever drawn.
 */
export const DomainLifecycleSchema = z.object({
  axis: z.string(),
  states: z.array(z.object({ value: z.string(), initial: z.boolean() })),
  arrows: z.array(z.object({ transition: z.string(), from: z.string(), to: z.string(), /** A rule the transition names is disputed. */ disputed: z.boolean() })),
});
export type DomainLifecycle = z.infer<typeof DomainLifecycleSchema>;

export const DomainConceptSchema = z.object({
  type: z.literal("concept"),
  slug: z.string(),
  /** The canonical name: `name` as declared, otherwise the slug. */
  name: z.string(),
  kind: z.enum(["entity", "value"]),
  aliases: z.array(z.string()),
  /** What tells one instance from another, in the model's words. */
  identity: z.string().nullable(),
  /** Its definition. */
  summary: z.string().nullable(),
  /** Its line in the domain document. */
  line: z.int().min(1),
  /** Stored state axes. */
  state: z.array(DomainAxisSchema),
  /** Properties worked out from other data. */
  derived: z.array(DomainAxisSchema),
  relations: z.array(z.object({ name: z.string(), to: namedSlug, cardinality: z.enum(["one", "many"]), summary: z.string().nullable() })),
  /** Relations of other concepts that lead here. */
  relatedFrom: z.array(z.object({ slug: z.string(), name: z.string(), relation: z.string() })),
  sources: z.array(DomainSourceSchema),
  /** The commit the cited lines were read at. Null when nothing is cited or the commit is unknown. */
  commit: z.string().nullable(),
  /** A cited file or quote is gone. */
  stale: z.boolean(),
  /** The rules it names under `invariants`, in the model's order. */
  invariants: z.array(DomainPointerSchema),
  /** One strip for each stored state axis. */
  lifecycles: z.array(DomainLifecycleSchema),
  /** Slugs of the transitions that change it, in the model's order. */
  transitions: z.array(z.string()),
  /** Of those, the ones no strip draws: without an axis, a `from` or a `to`. They are listed, never drawn. */
  listed: z.array(z.string()),
  /** Slugs of the transitions of other concepts that name it under `touches`. */
  touchedBy: z.array(z.string()),
  /** Addresses in force of the rules those transitions name, once each: the Transitions group. */
  transitionRules: z.array(z.string()),
  /** Addresses of the other rules in force whose text or examples mention it, in reading order: the Mentioning Rules group. */
  mentionedIn: z.array(z.string()),
});
export type DomainConcept = z.infer<typeof DomainConceptSchema>;

export const DomainActorSchema = z.object({
  type: z.literal("actor"),
  slug: z.string(),
  name: z.string(),
  aliases: z.array(z.string()),
  summary: z.string().nullable(),
  line: z.int().min(1),
  /** Slugs of the transitions it can cause. */
  transitions: z.array(z.string()),
  transitionRules: z.array(z.string()),
  mentionedIn: z.array(z.string()),
});
export type DomainActor = z.infer<typeof DomainActorSchema>;

export const DomainTransitionSchema = z.object({
  slug: z.string(),
  /** The concept that changes. */
  concept: namedSlug,
  axis: z.string().nullable(),
  /** Empty when the model names no starting value. */
  from: z.array(z.string()),
  to: z.string().nullable(),
  actors: z.array(namedSlug),
  touches: z.array(namedSlug),
  rules: z.array(DomainPointerSchema),
  /** The identifier of the check in the code that guards it. */
  check: z.string().nullable(),
  summary: z.string().nullable(),
  line: z.int().min(1),
  sources: z.array(DomainSourceSchema),
  commit: z.string().nullable(),
  stale: z.boolean(),
  /** A rule it names is disputed. */
  disputed: z.boolean(),
  /** A lifecycle strip draws it: it names an axis its concept stores, a `from` and a `to`. Otherwise it is only listed. */
  drawn: z.boolean(),
});
export type DomainTransition = z.infer<typeof DomainTransitionSchema>;

export const DomainSchema = z.object({
  /** The document of kind `domain`. Null when the project has none: there is then no model, and every list is empty. */
  document: z.object({ docKey: z.string(), id: z.string().nullable(), title: z.string(), path: z.string() }).nullable(),
  /** False when there is a domain document and its `Model` cannot be read; `diagnostics` and `notes` say why. */
  readable: z.boolean(),
  concepts: z.array(DomainConceptSchema),
  actors: z.array(DomainActorSchema),
  transitions: z.array(DomainTransitionSchema),
  /** Every rule a concept names under `invariants`, once each, in the order first named, with the concepts that name it. */
  invariants: z.array(DomainPointerSchema.extend({ concepts: z.array(namedSlug) })),
  /**
   * Who can cause what, straight from each transition's `actors`: `cells[t][a]` is true when
   * `transitions[t]` names `actors[a]`. Both lists are slugs in the model's order.
   */
  matrix: z.object({ actors: z.array(z.string()), transitions: z.array(z.string()), cells: z.array(z.array(z.boolean())) }),
  /** The rules the model points to and the rules that mention an entry, each once, by address in force, in their owning documents. */
  rules: z.record(z.string(), RuleRefSchema),
  /** What `check` says about the model. */
  diagnostics: z.array(DiagnosticSchema),
  notes: z.array(z.string()),
});
export type Domain = z.infer<typeof DomainSchema>;

/** `GET /api/domain`. */
export const DomainResponseSchema = z.object({ revision: z.string(), domain: DomainSchema });
export type DomainResponse = z.infer<typeof DomainResponseSchema>;

/** What the navigation needs of the domain model. */
export const DomainIndexSchema = z.object({
  /** The domain document's key. Null when the project has none. */
  docKey: z.string().nullable(),
  readable: z.boolean(),
  /** Concepts, then actors, in the model's order. */
  entries: z.array(DomainEntryRefSchema),
  transitions: z.int().min(0),
});
export type DomainIndex = z.infer<typeof DomainIndexSchema>;

export const AttentionSchema = z.object({
  /** Open disputes in reading order. Always shown first. Known regressions are in `regressions` when that list exists. */
  disputes: z.array(RuleRefSchema),
  errors: z.array(DiagnosticSchema),
  notes: z.array(DiagnosticSchema),
  // The lists of REV-01, as `status` has them. Null: they could not be read (see the inbox for why).
  regressions: z.array(RuleRefSchema).nullable(),
  worthConfirming: z.array(RuleRefSchema).nullable(),
  handEdited: z.array(RuleRefSchema).nullable(),
});
export type Attention = z.infer<typeof AttentionSchema>;

export const ProjectSummarySchema = z.object({
  modelVersion: z.literal(MODEL_VERSION),
  /** Changes whenever the files behind the model change. */
  revision: z.string(),
  project: z.object({
    name: z.string(),
    /** Absolute path of the project root. Local only; never committed. */
    root: z.string(),
    specRoot: z.string(),
  }),
  totals: z.object({
    documents: z.int().min(0),
    rules: LabelCountsSchema,
    /** Rules in force by implementation status tag. */
    status: countsByTag,
    /** The sizes of the documents added up; tokens are estimates (SIZE-01). */
    size: SpecSizeSchema,
    errors: z.int().min(0),
    notes: z.int().min(0),
  }),
  /** The status tags there are today, in their order. An open set: a tag in `totals.status` that is not here is shown as it is. */
  statuses: z.array(StatusInfoSchema),
  /** Documents by folder, folders in path order, product intent first within a folder. */
  groups: z.array(z.object({ folder: z.string(), documents: z.array(DocumentSummarySchema) })),
  /** Document keys in reading order for the combined view: product intent first, then by path (DOC-10). */
  order: z.array(z.string()),
  attention: AttentionSchema,
  /** The domain model's entries, for the World navigation (ONT-01). The whole model is `GET /api/domain`. */
  domain: DomainIndexSchema,
  /** RESERVED (gate 2, UI-07): code paths no document covers. Null until sync has looked. */
  uncoveredPaths: z.array(z.string()).nullable(),
  /** From project.toml (REV-08). Null only when project.toml cannot be read. */
  reviewMode: z.enum(["exceptions", "all"]).nullable(),
  /** RESERVED (gate 2): the commit `sync` last read. Null when sync has never run. */
  lastSyncedCommit: z.string().nullable(),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

/** `GET /api/documents`: every document in reading order, for the combined view. */
export const DocumentListSchema = z.object({
  revision: z.string(),
  documents: z.array(DocumentSchema),
});
export type DocumentList = z.infer<typeof DocumentListSchema>;

/** `GET /api/document?key=`. */
export const DocumentResponseSchema = z.object({
  revision: z.string(),
  document: DocumentSchema,
});
export type DocumentResponse = z.infer<typeof DocumentResponseSchema>;

// ---------------------------------------------------------------------------
// Search

export const SearchHitSchema = RuleRefSchema.extend({
  /** Where the query matched, best first. */
  matched: z.array(z.enum(["address", "id", "text", "example"])),
  /** The first example that matched, when the rule text did not. */
  example: z.string().nullable(),
});
export type SearchHit = z.infer<typeof SearchHitSchema>;

export const SearchResponseSchema = z.object({
  revision: z.string(),
  query: z.string(),
  /** Lower-cased words of the query, for highlighting. */
  terms: z.array(z.string()),
  labels: z.array(RuleLabelSchema),
  /** Hits before `limit` was applied. */
  total: z.int().min(0),
  hits: z.array(SearchHitSchema),
  /** Documents whose ID, title or path matched. */
  documents: z.array(DocumentSummarySchema),
});
export type SearchResponse = z.infer<typeof SearchResponseSchema>;

// ---------------------------------------------------------------------------
// Session, events, errors

/** What this server can do. The browser shows a placeholder for anything false. */
export const CapabilitiesSchema = z.object({
  reader: z.boolean(),
  /** Step 4. Rules carry their evidence and cited lines. */
  evidence: z.boolean(),
  /** Step 5. Confirm, edit then confirm, reject. Resolving a dispute is `InboxItem.actions.resolve`. */
  inbox: z.boolean(),
  /** Step 6. The activity view, run history per rule and the inbox's run filter. */
  activity: z.boolean(),
  /** Step 6. A running run is shown live and can be cancelled (UI-06). */
  runs: z.boolean(),
  /** UI-08. `document` and `sync` can be started here, with the outbound preview approved in the page. */
  startRuns: z.boolean(),
  /** UI-09. Automatic sync can be turned on and paused here; `RunListResponse.automatic` is then not null. */
  automaticSync: z.boolean(),
});
export type Capabilities = z.infer<typeof CapabilitiesSchema>;

/** `GET /api/session` and `POST /api/session`. */
export const SessionSchema = z.object({
  version: z.string(),
  /** Sent back in the `X-SpecKeeper-CSRF` header of every mutation. */
  csrfToken: z.string(),
  capabilities: CapabilitiesSchema,
  /** The project `speckeeper serve` was started in, for the page to open after signing in with the launch link. Null when it was started outside any project. */
  launchProject: z.string().nullable(),
});
export type Session = z.infer<typeof SessionSchema>;

export const SessionRequestSchema = z.object({ token: z.string().min(1) });

/** Events on `GET /api/events` (server-sent events; `event:` is the `type`). */
export const ServerEventSchema = z.discriminatedUnion("type", [
  /** Sent once on connect. */
  z.object({ type: z.literal("hello"), revision: z.string() }),
  /** Spec files, evidence files or project.toml changed, on disk or through an action here (UI-01). The inbox changes with them. */
  z.object({ type: z.literal("specs-changed"), revision: z.string() }),
  /**
   * A run started, moved on or ended, in this process or any other (UI-06).
   * The whole summary travels, so a page needs no second request to show it.
   * A run whose process died arrives once more, as `interrupted`.
   */
  z.object({ type: z.literal("run"), run: RunSummarySchema }),
  /** A run's record was purged. */
  z.object({ type: z.literal("run-removed"), id: z.string() }),
  /** Automatic sync of this project was turned on or off, paused, resumed, looked, started or ended a run, or was deferred (UI-09). */
  z.object({ type: z.literal("automatic-sync"), status: z.lazy(() => AutomaticSyncSchema) }),
]);
export type ServerEvent = z.infer<typeof ServerEventSchema>;

export const ApiErrorSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    /** `unauthorized`: no valid session. `forbidden`: host, origin or CSRF check failed. */
    kind: z.enum(["unauthorized", "forbidden", "not-found", "invalid-request", "failed"]),
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/** `POST /api/mutations/noop`: changes nothing; proves a client passes the mutation guard. */
export const NoopResponseSchema = z.object({ ok: z.literal(true) });

// ---------------------------------------------------------------------------
// Inbox (step 5, UI-02 to UI-04)

const reviewSource = z.strictObject({ path: z.string(), lines: z.tuple([z.int().min(1), z.int().min(1)]), quote: z.string().optional() });
const reviewTest = z.strictObject({ path: z.string(), name: z.string() });
const reviewRuleFields = {
  address: z.string(),
  documentId: z.string(),
  ruleId: z.string(),
  path: z.string(),
  line: z.int().min(1),
  label: z.enum(["confirmed", "observed", "disputed"]),
  /** Sent back as `expectText` with an action, so that it applies to the words the person saw. */
  text: z.string(),
  examples: z.array(z.string()),
  provenance: z.enum(["recorded", "hand", "hand-edited", "stale"]),
  evidence: z
    .strictObject({
      origin: z.enum(["document", "sync", "session", "hand"]),
      commit: z.string(),
      time: z.string().nullable(),
      model: z.string().nullable(),
      sources: z.array(reviewSource),
      tests: z.array(reviewTest),
    })
    .nullable(),
};
const reviewDisputed = z.strictObject({
  ...reviewRuleFields,
  dispute: z
    .strictObject({
      kind: z.enum(["changed", "removed"]),
      commit: z.string(),
      path: z.string(),
      hunk: z.string(),
      before: z.string(),
      after: z.string(),
      time: z.string().nullable(),
      sources: z.array(reviewSource),
      tests: z.array(reviewTest),
      proposed: z.strictObject({ address: z.string().nullable(), text: z.string(), example: z.string().nullable() }).nullable(),
    })
    .nullable(),
  commands: z.strictObject({ regression: z.string(), intended: z.string(), dismiss: z.string() }),
});
const reviewCounts = z.strictObject({
  confirmed: z.int().min(0),
  observed: z.int().min(0),
  disputed: z.int().min(0),
  awaitingReview: z.int().min(0),
});

/**
 * The review model, field for field what `speckeeper status --json` prints
 * (REV-01). It is declared in src/review/schema.ts; this is the same shape
 * written with nothing but `zod`, so the browser can load it. The server
 * fails to compile when the two differ (src/server/inbox.ts) and unknown
 * fields are rejected, so neither side can drift.
 */
export const ReviewSchema = z.strictObject({
  projectId: z.string().nullable(),
  specRoot: z.string(),
  reviewMode: z.enum(["exceptions", "all"]),
  disputes: z.array(reviewDisputed),
  regressions: z.array(reviewDisputed),
  worthConfirming: z.array(
    z.strictObject({
      ...reviewRuleFields,
      reason: z.string(),
      signals: z.array(z.enum(["likely-decision", "untested", "public-interface"])).min(1),
    }),
  ),
  awaitingReview: z.array(z.strictObject(reviewRuleFields)),
  documents: z.array(z.strictObject({ path: z.string(), id: z.string().nullable(), title: z.string().nullable(), rules: reviewCounts })),
  totals: z.strictObject({ documents: z.int().min(0), rules: reviewCounts }),
  handEdited: z.array(z.strictObject(reviewRuleFields)),
  uncoveredPaths: z.array(z.string()).nullable(),
  lastSyncedCommit: z.string().nullable(),
  problems: z.array(z.strictObject({ path: z.string(), line: z.int().min(1), message: z.string() })),
  sizes: ProjectSizeSchema,
});
export type Review = z.infer<typeof ReviewSchema>;

/**
 * How a test cited for a rule compares with it (CHECK-01 to CHECK-07), worked
 * out from the record in the evidence. An open set of states: `phrase` is how
 * it reads beside the rule, and never says that the test passes.
 */
export const TestCheckSchema = z.object({
  path: z.string(),
  name: z.string(),
  /** `never-checked`, `needs-recheck`, `still-checks`, `no-longer`, `cannot-tell`, `dismissed` or `unreadable`. */
  state: z.string(),
  phrase: z.string(),
  /** The day of the last comparison; null when there was none. */
  checkedOn: z.string().nullable(),
  /** The test could not be told apart from the rest of its file, so any change to the file counts. */
  wholeFile: z.boolean(),
});
export type TestCheck = z.infer<typeof TestCheckSchema>;

/** `GET /api/test-checks?address=`. */
export const TestChecksResponseSchema = z.object({ address: z.string(), checks: z.array(TestCheckSchema) });
export type TestChecksResponse = z.infer<typeof TestChecksResponseSchema>;

/** A test's lines as the inbox shows them. */
export const TestExcerptSchema = z.object({
  startLine: z.int().min(1),
  lines: z.array(z.string()),
  /** The commit it was read from; null for the file as it is now. */
  commit: z.string().nullable(),
  truncated: z.boolean(),
});
export type TestExcerpt = z.infer<typeof TestExcerptSchema>;

/** Digests of what was compared. They go back with a dismissal, so that it is about what the person saw. */
export const TestCheckDigestsSchema = z.object({ rule: z.string().max(100), examples: z.string().max(100), test: z.string().max(100) });

/** A comparison that waits for a person (CHECK-04). */
export const TestFindingSchema = z.object({
  path: z.string(),
  name: z.string(),
  result: z.enum(["no-longer", "cannot-tell"]),
  phrase: z.string(),
  reason: z.string(),
  day: z.string(),
  model: z.string(),
  /** Lines of the test that the model quoted, looked up before the answer was accepted. */
  quotedLines: z.array(z.int().min(1)),
  wholeFile: z.boolean(),
  /** The test when it last checked the rule. Null when Git does not have it, or when it never did: `beforeMissing` says which. */
  before: TestExcerptSchema.nullable(),
  beforeMissing: z.enum(["first-comparison", "not-in-git"]).nullable(),
  /** True when the test is as it was: the rule or its examples changed. */
  testUnchanged: z.boolean(),
  now: TestExcerptSchema,
  digests: TestCheckDigestsSchema,
});
export type TestFinding = z.infer<typeof TestFindingSchema>;

export const INBOX_KINDS = ["dispute", "regression", "test-check", "worth-confirming", "hand-edited", "awaiting-review"] as const;
export const InboxKindSchema = z.enum(INBOX_KINDS);
export type InboxKind = z.infer<typeof InboxKindSchema>;

/**
 * One rule awaiting a decision, as the inbox draws it. Everything here is for
 * the page and is derived from `review` and the reader's model; the decision
 * lists themselves are `review`, unchanged.
 */
export const InboxItemSchema = z.object({
  /** Stable across refreshes: the kind and the rule address, and for `test-check` the test. */
  id: z.string(),
  /**
   * The first list of `review`, in the order of REV-01, that holds the rule. A rule is listed once, except that a
   * finding about one of its tests (`test-check`) is an item of its own: it is another question.
   */
  kind: InboxKindSchema,
  address: z.string(),
  documentId: z.string(),
  docKey: z.string(),
  docTitle: z.string(),
  /** The rule text as `review` has it: the `expectText` of an action on this item. */
  text: z.string(),
  /** Why it is here, e.g. the confirm hint. */
  reason: z.string().nullable(),
  signals: z.array(z.enum(["likely-decision", "untested", "public-interface"])),
  /** The rule as the reader has it: rich text, examples, cited lines, tests, dispute. Null when the two were read at different moments. */
  rule: RuleSchema.nullable(),
  /** The run that produced it: the one that raised the dispute, or the one that wrote the rule. Null when no record of it exists. */
  runId: z.string().nullable(),
  /** RESERVED (gate 2). A rewrite shown as before and after text (UI-03). */
  rewrite: z.object({ before: z.string(), after: z.string() }).nullable(),
  /** What can be done to it here. `resolve`: the dispute can be settled here (`API.resolve`); which ways are open follows from `rule.dispute`. */
  actions: z.object({ confirm: z.boolean(), edit: z.boolean(), reject: z.boolean(), resolve: z.boolean() }),
  /** Why nothing can be done to it, when that is so. */
  blocked: z.string().nullable(),
  /**
   * For a dispute or a known regression in a project with a domain model (ONT-03): the concepts and actors the
   * rule is tied to, each with how (the concept names it as an invariant, a transition on it names the rule, the
   * rule's words mention it), and the other invariant rules of those concepts. Null for every other kind, and
   * without a model. It informs; nothing is asked about it.
   */
  domain: z
    .object({
      entries: z.array(DomainEntryRefSchema.extend({ via: z.array(z.enum(["invariant", "transition", "mention"])) })),
      invariants: z.array(z.object({ address: z.string(), docKey: z.string(), ruleKey: z.string(), label: RuleLabelSchema, concepts: z.array(z.string()) })),
    })
    .nullable(),
  /** For `test-check`: the finding. Null for every other kind. */
  test: TestFindingSchema.nullable(),
  /** How each test the rule cites compares with it. */
  testChecks: z.array(TestCheckSchema),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

/** `GET /api/inbox`. */
export const InboxResponseSchema = z.object({
  revision: z.string(),
  /** Exactly what `speckeeper status --json` prints. */
  review: ReviewSchema,
  /** Disputes first, then known regressions, findings about tests, worth confirming, hand-edited, and in review mode `all` every other observed rule (REV-01, UI-02). */
  items: z.array(InboxItemSchema),
  /** False when the project is not in a Git repository: a decision then cannot be undone, and is only written when the request says `acceptNoUndo`. */
  git: z.boolean(),
  /** False when there is no project.toml, so the review mode cannot be changed here. */
  configured: z.boolean(),
});
export type InboxResponse = z.infer<typeof InboxResponseSchema>;

const expectText = z.string().max(100_000);
const acceptNoUndo = z.boolean().optional();

/** How to take back what an action wrote: with Git, where Git can (UI-04). */
export const UndoSchema = z.object({
  /** False when the project is not in a Git repository. */
  git: z.boolean(),
  /** Files written that Git has a committed version of. */
  restorable: z.array(z.string()),
  /** Files written that Git has never committed: it cannot bring their earlier contents back. */
  unrestorable: z.array(z.string()),
});
export type Undo = z.infer<typeof UndoSchema>;

const written = {
  /** Files written, Markdown before its evidence. */
  filesWritten: z.array(z.string()),
  undo: UndoSchema,
  /** The revision after the action. */
  revision: z.string(),
};

/** `POST /api/inbox/confirm`: `speckeeper confirm <address>...`. An address is a rule, or a document for all its observed rules. */
export const ConfirmRequestSchema = z.object({
  targets: z.array(z.object({ address: z.string().min(1).max(500), expectText: expectText.optional() })).min(1).max(2000),
  acceptNoUndo,
});
export type ConfirmRequest = z.infer<typeof ConfirmRequestSchema>;

export const ConfirmResponseSchema = z.object({
  /** False when any rule was refused or a file could not be written. */
  ok: z.boolean(),
  /** One per rule, in the order given. */
  results: z.array(z.object({ address: z.string(), outcome: z.enum(["confirmed", "already-confirmed", "refused"]), message: z.string().nullable() })),
  ...written,
});
export type ConfirmResponse = z.infer<typeof ConfirmResponseSchema>;

/** `POST /api/inbox/edit`: `speckeeper confirm <address> --text <new wording>`. */
export const EditRequestSchema = z.object({
  address: z.string().min(1).max(500),
  /** The wording the person saw. Required: an edit is always of words someone read. */
  expectText,
  text: z.string().max(100_000),
  acceptNoUndo,
});
export type EditRequest = z.infer<typeof EditRequestSchema>;

export const EditResponseSchema = z.object({
  ok: z.boolean(),
  address: z.string(),
  outcome: z.enum(["confirmed", "refused"]),
  message: z.string().nullable(),
  /** True when the wording was changed, false when it was confirmed as it stood. */
  reworded: z.boolean(),
  ...written,
});
export type EditResponse = z.infer<typeof EditResponseSchema>;

/** `POST /api/inbox/reject`: `speckeeper reject <address> [--reason <text>]`. */
export const RejectRequestSchema = z.object({
  address: z.string().min(1).max(500),
  expectText: expectText.optional(),
  reason: z.string().max(1000).optional(),
  acceptNoUndo,
});
export type RejectRequest = z.infer<typeof RejectRequestSchema>;

export const RejectResponseSchema = z.object({
  ok: z.boolean(),
  address: z.string(),
  rejected: z.boolean(),
  /** Why it was refused; null when it was not. */
  message: z.string().nullable(),
  removed: z.object({ text: z.string(), examples: z.array(z.string()) }).nullable(),
  /** Cited sources that could not be read, so a change to them will not reopen the question. */
  unreadSources: z.array(z.string()),
  ...written,
});
export type RejectResponse = z.infer<typeof RejectResponseSchema>;

/**
 * `POST /api/inbox/resolve`: `speckeeper resolve <address> --regression | --intended [--text <t>] [--example <e>] | --dismiss <reason>` (GIT-06).
 * - `regression`: the rule is right; it stays as it is and is listed as a known regression until a sync finds the behavior restored.
 * - `intended`: the code is right; the rule moves to History and `text` (default: the proposed text) takes its place as a
 *   confirmed rule. Where the behavior was removed and no text is given, the rule is retired.
 * - `dismiss`: the finding is wrong or does not matter; the marker comes off and the same change is not raised again.
 */
export const ResolutionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("regression") }),
  z.object({ kind: z.literal("intended"), text: z.string().min(1).max(100_000).optional(), example: z.string().min(1).max(100_000).optional() }),
  z.object({ kind: z.literal("dismiss"), reason: z.string().min(1).max(1000) }),
]);
export type ResolutionRequest = z.infer<typeof ResolutionSchema>;

export const ResolveRequestSchema = z.object({
  address: z.string().min(1).max(500),
  /** The rule text the person saw. Required: a dispute is settled about words someone read. */
  expectText,
  resolution: ResolutionSchema,
  acceptNoUndo,
});
export type ResolveRequest = z.infer<typeof ResolveRequestSchema>;

export const ResolveResponseSchema = z.object({
  ok: z.boolean(),
  address: z.string(),
  resolution: z.enum(["regression", "intended", "dismiss"]),
  resolved: z.boolean(),
  /** Why it was refused; null when it was not. */
  message: z.string().nullable(),
  /** `intended`: the confirmed rule that took the old one's place. */
  replacement: z.object({ address: z.string(), text: z.string(), example: z.string().nullable() }).nullable(),
  /** `intended` for removed behavior: the rule was retired to History. */
  retired: z.boolean(),
  ...written,
});
export type ResolveResponse = z.infer<typeof ResolveResponseSchema>;

/** `POST /api/inbox/dismiss-test`: `speckeeper recheck <address> --dismiss <reason> --test <path>::<name>` (CHECK-04). */
export const DismissTestCheckRequestSchema = z.object({
  address: z.string().min(1).max(500),
  path: z.string().min(1).max(1000),
  name: z.string().min(1).max(1000),
  reason: z.string().min(1).max(1000),
  /** What the person saw. Required: a finding is dismissed about words and code someone read. */
  expect: TestCheckDigestsSchema,
  acceptNoUndo,
});
export type DismissTestCheckRequest = z.infer<typeof DismissTestCheckRequestSchema>;

export const DismissTestCheckResponseSchema = z.object({
  ok: z.boolean(),
  address: z.string(),
  dismissed: z.boolean(),
  /** Why it was refused; null when it was not. */
  message: z.string().nullable(),
  ...written,
});
export type DismissTestCheckResponse = z.infer<typeof DismissTestCheckResponseSchema>;

/** `POST /api/review-mode`: `speckeeper review <mode>`. */
export const ReviewModeRequestSchema = z.object({ mode: z.enum(["exceptions", "all"]) });
export const ReviewModeResponseSchema = z.object({
  ok: z.literal(true),
  mode: z.enum(["exceptions", "all"]),
  changed: z.boolean(),
  revision: z.string(),
});
export type ReviewModeResponse = z.infer<typeof ReviewModeResponseSchema>;

// ---------------------------------------------------------------------------
// Runs (step 6: UI-05, UI-06, UI-07). A run on the wire is its record with the
// derived figures, exactly as `speckeeper runs --json` prints it
// (`RunSummarySchema` and `RunDetailSchema` of src/runs/schema.ts).

/** How one attempt of automatic sync ended. `deferred` and `failed` have no run; the others are `SyncOutcome`s. */
export const AUTOMATIC_OUTCOMES = ["baseline", "up-to-date", "written", "unchanged", "paused", "gap", "not-analyzed", "failed", "cancelled", "declined", "dry-run", "offline"] as const;

/**
 * Automatic sync of one project (UI-09), as the shell and the activity page
 * show it. Its settings are this person's on this machine: they are kept
 * beside the registry, never in the repository.
 */
export const AutomaticSyncSchema = z.object({
  enabled: z.boolean(),
  /**
   * `off`; `watching`: on, waiting for HEAD to move; `running`: an automatic
   * run is at work; `paused`: on and not acting, and `reason` says why: the
   * person paused it, the daily limit is reached, or what it would send has
   * changed since it was turned on.
   */
  state: z.enum(["off", "watching", "running", "paused"]),
  reason: z.string().nullable(),
  /** Why it is paused, for the page to offer the way out. */
  pausedBy: z.enum(["person", "limit", "consent"]).nullable(),
  /** HEAD when it last looked. */
  head: z.string().nullable(),
  branch: z.string().nullable(),
  dailyLimitUsd: z.number().min(0).nullable(),
  /**
   * Spend of today's automatic runs, local time. A billed cost and a
   * list-price estimate count alike; a run whose cost is unknown counts as
   * the part that is known, else as the estimate shown before it sent.
   * `spendUnknown`: some run has neither, so the figure is a lower bound.
   */
  spentTodayUsd: z.number().min(0),
  spendUnknown: z.boolean(),
  /** Whether automatic runs also write to spec files with uncommitted changes. */
  allowDirty: z.boolean(),
  /** The last time it had something to do: a run, or a reason there was none. */
  lastAttempt: z
    .object({ at: z.string(), head: z.string(), outcome: z.enum(AUTOMATIC_OUTCOMES), runId: z.string().nullable(), reason: z.string().nullable() })
    .nullable(),
  /** Set while it waits for something else to finish: another command holds the lock. It tries again at the next check. */
  deferred: z.string().nullable(),
  lastCheckAt: z.string().nullable(),
  /** Null when it is not looking: off, paused, or the server has no timer. */
  nextCheckAt: z.string().nullable(),
  intervalSeconds: z.number().min(0).nullable(),
});
export type AutomaticSync = z.infer<typeof AutomaticSyncSchema>;

/**
 * What turning automatic sync on means, shown before it is (PRV-02, UI-09):
 * from then on code is sent to the model without a person approving each
 * time. `digest` names exactly this, and comes back with the request to turn
 * it on; when the settings behind it change later, automatic sync stops until
 * a person has read it again.
 */
export const AutomaticDisclosureSchema = z.object({
  digest: z.string(),
  /** `claude-code`, or `replay` when answers come from a recorded file. */
  provider: z.string(),
  model: z.string(),
  /** On whose account, in a sentence. */
  account: z.string(),
  notices: z.array(z.string()),
  /** What a run sends, in sentences. */
  sends: z.array(z.string()),
  /** Globs never read (PRV-01); .gitignore applies besides. */
  exclude: z.array(z.string()),
  /** False when there is no project.toml: the default exclusions apply. */
  configured: z.boolean(),
  /** Names of environment variables whose values are replaced before sending, and the patterns that are. */
  redactEnv: z.array(z.string()),
  redactPatterns: z.array(z.string()),
  /** Commits it would take up at its first check; null when that cannot be told (never synced, a gap, no Git). */
  pendingCommits: z.int().min(0).nullable(),
  /** Why it cannot be turned on; null when it can. */
  blocked: z.string().nullable(),
});
export type AutomaticDisclosure = z.infer<typeof AutomaticDisclosureSchema>;

/** `GET API.automaticSync`. */
export const AutomaticSyncResponseSchema = z.object({ status: AutomaticSyncSchema, disclosure: AutomaticDisclosureSchema });
export type AutomaticSyncResponse = z.infer<typeof AutomaticSyncResponseSchema>;

const dailyLimit = z.number().min(0.01).max(10_000);
/** `POST API.automaticSync`. Turning it on is an act of its own: it carries the digest of the disclosure the person read. */
export const AutomaticSyncRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enable"), consent: z.string().min(8).max(200), dailyLimitUsd: dailyLimit, allowDirty: z.boolean().optional() }),
  z.object({ action: z.literal("disable") }),
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("resume") }),
  z.object({ action: z.literal("limit"), dailyLimitUsd: dailyLimit }),
]);
export type AutomaticSyncRequest = z.infer<typeof AutomaticSyncRequestSchema>;
export const AutomaticSyncChangeSchema = z.object({ ok: z.literal(true), status: AutomaticSyncSchema });

/**
 * `GET API.syncStatus`: the gate 2 loop at a glance (GIT-07, REV-01), with
 * nothing sent and nothing written to find it out.
 */
export const SyncStatusSchema = z.object({
  /** False when the folder is not a Git repository: sync reads commits and cannot run. */
  git: z.boolean(),
  configured: z.boolean(),
  /** Null when HEAD is detached, or without Git. */
  branch: z.string().nullable(),
  /** Null without Git or before the first commit. */
  head: z.string().nullable(),
  /**
   * `never`: sync has not run here; the first run records HEAD as the
   * baseline and analyzes nothing. `gap`: the last synced commit is not an
   * ancestor of HEAD, as after a rebase or a force-push.
   */
  state: z.enum(["no-git", "no-commits", "never", "up-to-date", "ahead", "gap"]),
  lastSyncedCommit: z.string().nullable(),
  /** The branch whose checkpoint this one starts from, when it has none of its own. */
  inheritedFrom: z.string().nullable(),
  /** Commits from the last synced commit to HEAD; null when that cannot be counted. */
  ahead: z.int().min(0).nullable(),
  /** Changed code no document covers (GIT-03), and the folders that hold it, for `document`. */
  uncoveredPaths: z.array(z.string()),
  uncoveredFolders: z.array(z.string()),
  disputes: z.int().min(0),
  regressions: z.int().min(0),
  /** The newest sync run. */
  lastRun: RunSummarySchema.nullable(),
  /**
   * True when the newest sync run looked at this HEAD and the last synced
   * commit did not move to it: something was not analyzed, was declined or
   * failed. `lastRun` says what. Never to be shown as clean (GIT-08).
   */
  held: z.boolean(),
  /** Spec and evidence files with uncommitted changes. Sync skips a document whose spec file is among them unless told otherwise; SpecKeeper never commits (FLOW-01). */
  uncommittedSpecs: z.array(z.string()),
  model: z.string(),
  notices: z.array(z.string()),
  automatic: AutomaticSyncSchema,
});
export type SyncStatus = z.infer<typeof SyncStatusSchema>;

/** `GET /api/runs?limit=&before=&command=&outcome=a,b&trigger=&document=&rule=`: runs, newest first. */
export const RunListResponseSchema = z.object({
  runs: z.array(RunSummarySchema),
  /** Pass as `before` for the next page; null when there is no more. */
  next: z.string().nullable(),
  /** Records met on the way that cannot be shown: damaged, or written by a newer version. */
  unreadable: z.array(z.object({ id: z.string(), message: z.string() })),
  /** Automatic sync of this project (UI-09). Null: this server has none. */
  automatic: AutomaticSyncSchema.nullable(),
  /** Every command a run record of this project names, sorted: what the list can be filtered by. */
  commands: z.array(z.string()),
});
export type RunListResponse = z.infer<typeof RunListResponseSchema>;

/** Where a rule a run touched is in the reader now. */
export const RunRuleLinkSchema = z.object({
  address: z.string(),
  docKey: z.string(),
  ruleKey: z.string(),
  label: RuleLabelSchema,
});
export type RunRuleLink = z.infer<typeof RunRuleLinkSchema>;

/** `GET /api/run?id=`: one run with the exact diff it wrote. */
export const RunResponseSchema = z.object({
  /**
   * The record. `diff` and `pendingWrite.diff` are exact, unless `diffCut`:
   * then each holds its first whole lines up to the server's limit.
   */
  run: RunDetailSchema,
  /** Bytes of the diffs as recorded. */
  diffBytes: z.int().min(0),
  /** True when a diff was too large to send whole. `speckeeper runs <id>` prints all of it. */
  diffCut: z.boolean(),
  /** The touched rules that exist now, for links to the reader. A rule not listed is gone, or its document cannot be read. */
  rules: z.array(RunRuleLinkSchema),
  /** Items now in the inbox that this run produced. */
  inboxItems: z.int().min(0),
  /**
   * True while the run waits for its outbound preview to be approved or
   * declined on this page (`API.approveRun`). False for a run that waits in
   * the terminal that started it.
   */
  awaitsApprovalHere: z.boolean(),
  /**
   * For a `sync` run, what kind it was, so the page need not read it out of
   * sentences. `baseline`: it recorded HEAD and analyzed nothing. `gap`: the
   * last synced commit was not an ancestor of HEAD. `uncommitted`: documents
   * it skipped, before or after asking, because their spec files had
   * uncommitted changes. `wouldWrite`: the diff a dry run started from this
   * server would have written, which no record keeps; it is held in memory
   * until the server stops, and is null for every other run. Null for any
   * other command.
   */
  sync: z.object({ kind: z.enum(["baseline", "gap", "range"]), uncommitted: z.array(z.string()), wouldWrite: z.string().nullable() }).nullable(),
  /**
   * For a run whose audit changed files (an `audit`, or an import that ended with one), whether it can be undone now
   * (UI-16). `possible` is false when a file has changed since: `changed` names each. Null for every other run, for an
   * audit that was undone, and once a later audit has taken the place of its copy.
   */
  auditUndo: z.object({ possible: z.boolean(), changed: z.array(z.string()) }).nullable(),
  /**
   * For a `document` run that sent something, how much of the chosen source it read, and every file it did not read
   * with the reason (NEW-16): what `speckeeper document` prints at its end. No record keeps it, so like
   * `sync.wouldWrite` it is held in memory for runs started from this server until the server stops, and is null
   * for a run that is at work, for one started in a terminal, and for every other command.
   */
  coverage: z.object({ files: z.int().min(0), read: z.int().min(0), unread: z.array(z.object({ path: z.string(), reason: z.string() })) }).nullable(),
});
export type RunResponse = z.infer<typeof RunResponseSchema>;

/** `GET /api/rule-runs?address=`: the runs that touched a rule, also one that no longer exists. Newest first. */
export const RuleRunsResponseSchema = z.object({
  address: z.string(),
  runs: z.array(RuleRunSchema),
});
export type RuleRunsResponse = z.infer<typeof RuleRunsResponseSchema>;

/** `POST /api/runs/cancel`: asks a running run to stop, as `requestCancel` does for the CLI. */
export const CancelRunRequestSchema = z.object({ id: RunIdSchema });
export const CancelRunResponseSchema = z.object({
  ok: z.literal(true),
  /**
   * `requested`: the run stops at its next check and writes nothing further.
   * `not-running`: it had already ended; `run` says how.
   */
  result: z.enum(["requested", "not-running"]),
  run: RunSummarySchema,
});
export type CancelRunResponse = z.infer<typeof CancelRunResponseSchema>;

// Starting a command from the page (UI-08). `POST API.startRun` starts the run,
// which records its outbound preview with `approval: "pending"` and waits; the
// page shows that preview on the run's page and answers with
// `POST API.approveRun`. Nothing is sent to a provider before `approve: true`.
// A run started in a terminal waits for its answer there, not here.

export const StartRunRequestSchema = z.discriminatedUnion("command", [
  /** `speckeeper document <paths> [--dry-run] [--model <name>] [--max-rules <n>] [--allow-dirty]`. */
  z.object({
    command: z.literal("document"),
    /** Folders and files, relative to the project root. Empty for the whole project. */
    paths: z.array(z.string().min(1).max(1000)).max(5000),
    dryRun: z.boolean().optional(),
    /** Instead of the model in project.toml. */
    model: z.string().min(1).max(100).optional(),
    maxRules: z.int().min(1).max(50).optional(),
    allowDirty: z.boolean().optional(),
    /** Required to write in a folder without Git, where a write cannot be undone (APP-04). The page asks first. */
    acceptNoUndo: z.boolean().optional(),
    /**
     * The feature map the developer went on with, as `speckeeper document --pick` passes it (UI-14, NEW-12): each
     * feature becomes one document, the implementation document, the product document and the decisions follow,
     * and files of `paths` that are in no feature are left out. Without it one document is planned per folder.
     */
    features: z
      .array(z.object({ name: z.string().min(1).max(200), scope: z.string().max(1000), paths: z.array(z.string().min(1).max(1000)).min(1).max(5000) }))
      .min(1)
      .max(500)
      .optional(),
    /** What the project is, in the words of the model that mapped it; goes with `features`. */
    about: z.string().max(4000).optional(),
    /** False leaves out the audit an import of mapped features ends with (`--no-audit`). Only with `features`. */
    audit: z.boolean().optional(),
  }),
  /** `speckeeper audit [--dry-run] [--model <name>] [--allow-dirty]` (UI-15). */
  z.object({
    command: z.literal("audit"),
    dryRun: z.boolean().optional(),
    model: z.string().min(1).max(100).optional(),
    /** Also write to spec files a person has changed and not committed. */
    allowDirty: z.boolean().optional(),
    /** Required to write in a folder without Git (APP-04). The audit keeps its own copy for undo all the same. */
    acceptNoUndo: z.boolean().optional(),
  }),
  /**
   * `speckeeper domain [--dry-run] [--model <name>]` (ONT-04 of the workspace): writes or refreshes the domain model
   * from the rules there are and the lines they cite. Like an audit it waits once, with what it would send and the
   * estimated cost; nothing it writes waits for an answer.
   */
  z.object({
    command: z.literal("domain"),
    dryRun: z.boolean().optional(),
    model: z.string().min(1).max(100).optional(),
    /** Required to write in a folder without Git (APP-04). */
    acceptNoUndo: z.boolean().optional(),
  }),
  /** `speckeeper sync [--from <commit> | --baseline] [--dry-run] [--model <name>] [--allow-dirty]`. */
  z.object({
    command: z.literal("sync"),
    /** Analyze from this commit instead of the last synced one: a backfill, or the way across a gap. */
    from: z.string().min(1).max(200).regex(/^[^-\s][^\s]*$/).optional(),
    /** Record HEAD as the last synced commit and analyze nothing. Not with `from`. */
    baseline: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    model: z.string().min(1).max(100).optional(),
    /** Write to spec files with uncommitted changes too; without it their documents are skipped and the range stays unsynced. */
    allowDirty: z.boolean().optional(),
  }),
]);
export type StartRunRequest = z.infer<typeof StartRunRequestSchema>;

/**
 * The run as started: running with `preview.approval` pending when something
 * would be sent, or already ended when nothing could be. `run` is null for a
 * `sync` that found HEAD already synced and for an `audit` of a specification
 * without rules: there was nothing to do, so no run was recorded, and
 * `nothing` says so.
 */
export const StartRunResponseSchema = z.object({ ok: z.literal(true), run: RunSummarySchema.nullable(), preview: OutboundPreviewSchema.nullable(), nothing: z.string().nullable() });
export type StartRunResponse = z.infer<typeof StartRunResponseSchema>;

export const ApproveRunRequestSchema = z.object({ id: RunIdSchema, approve: z.boolean() });
export const ApproveRunResponseSchema = z.object({ ok: z.literal(true), run: RunSummarySchema });

/** `POST API.undoAudit`: `speckeeper audit --undo` for the audit of run `id` (UI-16). Refused when that is not the audit a copy is kept of. */
export const UndoAuditRequestSchema = z.object({
  id: RunIdSchema,
  /** Required in a folder without Git, as for every write there (APP-04). */
  acceptNoUndo: z.boolean().optional(),
});
export const UndoAuditResponseSchema = z.object({
  ok: z.literal(true),
  /** The recorded run of the undo. */
  runId: RunIdSchema,
  filesRestored: z.array(z.string()),
  /** Created by the audit and deleted now. */
  filesDeleted: z.array(z.string()),
});
export type UndoAuditResponse = z.infer<typeof UndoAuditResponseSchema>;

// ---------------------------------------------------------------------------
// The plan of `document`, before any run (NEW-02, UI-08)

/** One document `speckeeper document` would write to: an existing one, or a new one for a directory. */
export const PlannedDocumentSchema = z.object({
  /** The spec file of an existing document, or the first glob of a new one. */
  key: z.string(),
  existing: z.object({ id: z.string(), path: z.string(), title: z.string() }).nullable(),
  /** The globs it covers. */
  paths: z.array(z.string()),
  /** The surveyed files it covers, sorted. Names only: no file has been opened. */
  files: z.array(z.string()),
  /** Why nothing can be written to it, so nothing would be sent for it; null when it can. */
  blocked: z.string().nullable(),
  /** True when its spec file has uncommitted changes: new rules for it are skipped unless `allowDirty`. */
  uncommitted: z.boolean(),
});
export type PlannedDocument = z.infer<typeof PlannedDocumentSchema>;

/** `GET API.plan`: what `speckeeper document` would propose for the whole project. */
export const PlanResponseSchema = z.object({
  /** False in a folder without Git: every file was listed, the revision is unknown, and a write cannot be undone. */
  git: z.boolean(),
  /** The commit that would be analyzed, or "unknown". */
  revision: z.string(),
  /** False when the folder has no project.toml. */
  configured: z.boolean(),
  specRoot: z.string(),
  /** The model project.toml names, or the default. */
  model: z.string(),
  /** What the person should know before starting: answers replayed from a file, ignored API keys, secrets not set. */
  notices: z.array(z.string()),
  /** Files that may be read. */
  files: z.int().min(0),
  /** Files left out before anything is read (PRV-01). */
  leftOut: z.object({ excluded: z.int().min(0), ignored: z.int().min(0), notSource: z.int().min(0) }),
  documents: z.array(PlannedDocumentSchema),
});
export type PlanResponse = z.infer<typeof PlanResponseSchema>;

/** `POST API.pickFolders`: the folders a model would document. All text is the model's, and is only ever drawn as text. */
export const PickFoldersResponseSchema = z.object({
  ok: z.literal(true),
  runId: RunIdSchema,
  /** What the project is. */
  about: z.string(),
  /** What was left out, and why. */
  leftOut: z.string(),
  /** By `PlannedDocument.key`. */
  picks: z.array(z.object({ key: z.string(), reason: z.string() })),
  /**
   * The features, in the model's order (UI-14). `keys` are the planned folders of each, by `PlannedDocument.key`; a
   * folder is in one feature at most. `paths` are the globs of those folders, as `StartRunRequest.features` takes them.
   */
  features: z.array(z.object({ name: z.string(), scope: z.string(), reason: z.string(), keys: z.array(z.string()), paths: z.array(z.string()) })),
  /** The folders in no feature, by `PlannedDocument.key`; `reason` is null when only `leftOut` says why. */
  omitted: z.array(z.object({ key: z.string(), reason: z.string().nullable() })),
});
export type PickFoldersResponse = z.infer<typeof PickFoldersResponseSchema>;

// ---------------------------------------------------------------------------
// Projects: the folders this workspace tracks (the registry, src/server/registry.ts)

export const ProjectIdSchema = z.string().regex(/^[a-z0-9]{8,32}$/);

/**
 * One tracked project as the project list shows it. Everything but the
 * registry's own fields is null when it cannot be read: the folder is gone
 * (`missing`) or something in it stops the reader (`unreadable`).
 */
export const TrackedProjectSchema = z.object({
  id: ProjectIdSchema,
  /** The folder's absolute path. Local only. A folder name is untrusted text and is only ever drawn as text. */
  path: z.string(),
  name: z.string(),
  addedAt: z.string(),
  lastOpenedAt: z.string().nullable(),
  /** `missing`: the folder is not there, or is not a folder any more. `unreadable`: it is there and could not be read; `problem` says why. */
  state: z.enum(["ok", "missing", "unreadable"]),
  problem: z.string().nullable(),
  git: z.boolean().nullable(),
  /** Whether `.speckeeper/project.toml` exists. */
  configured: z.boolean().nullable(),
  specRoot: z.string().nullable(),
  totals: z.object({ documents: z.int().min(0), rules: LabelCountsSchema, status: countsByTag, statuses: z.array(StatusInfoSchema) }).nullable(),
  /** Items in its inbox. Null when the review lists could not be read. */
  inbox: z.int().min(0).nullable(),
  /** The run at work in it now. */
  running: RunSummarySchema.nullable(),
  /** Its newest run, running or not. */
  lastRun: RunSummarySchema.nullable(),
});
export type TrackedProject = z.infer<typeof TrackedProjectSchema>;

/** `GET API.projects`. */
export const ProjectListResponseSchema = z.object({
  projects: z.array(TrackedProjectSchema),
  /** The registry file, so the person knows where the list is kept. */
  registry: z.string(),
  /** Where a damaged registry file was moved to, when that happened since the server started. */
  setAside: z.string().nullable(),
  /** Whether this machine has a folder dialog the server can open. */
  folderDialog: z.boolean(),
  /** Whether this machine has a terminal the server can open. */
  terminal: z.boolean(),
});
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;

/** `POST API.chooseFolder`. `unsupported`: no dialog on this system; type the path instead. */
export const ChooseFolderResponseSchema = z.object({
  ok: z.literal(true),
  result: z.enum(["chosen", "cancelled", "unsupported", "failed"]),
  path: z.string().nullable(),
  message: z.string().nullable(),
});
export type ChooseFolderResponse = z.infer<typeof ChooseFolderResponseSchema>;

/** `POST API.openTerminal`. The project is the one in the route; the body names nothing. */
export const OpenTerminalRequestSchema = z.strictObject({});
export const OpenTerminalResponseSchema = z.object({ ok: z.literal(true) });

export const ProjectPathRequestSchema = z.object({ path: z.string().min(1).max(4096) });

/** `POST API.addProject`. `connect`: also add what the page showed as missing from the user's Claude Code setup. */
export const AddProjectRequestSchema = ProjectPathRequestSchema.extend({
  connect: z.boolean().default(false),
  /** For a folder without Git: `git` makes it a repository with a first commit, `github` also creates a private one on GitHub and pushes. */
  repository: z.enum(["none", "git", "github"]).default("none"),
});

/** What making a folder a repository would do: src/repository. */
export const RepositoryPlanSchema = z.object({
  ignores: z.array(z.string()),
  github: z.object({ account: z.string(), name: z.string() }).nullable(),
  githubProblem: z.string().nullable(),
});

/** What it did. `problem` is null when everything asked for was done. */
export const RepositoryResultSchema = z.object({
  initialized: z.boolean(),
  commit: z.string().nullable(),
  github: z.object({ url: z.string(), pushed: z.boolean() }).nullable(),
  problem: z.string().nullable(),
  notes: z.array(z.string()),
});
export type RepositoryResult = z.infer<typeof RepositoryResultSchema>;

/** The user's Claude Code setup: src/connect. */
export const ClaudeCodeSchema = z.object({
  /** Whether Claude Code was found for this user. When not, `parts` is empty. */
  found: z.boolean(),
  parts: z.array(
    z.object({
      kind: z.enum(["server", "skill"]),
      name: z.string(),
      where: z.string(),
      /** `missing`: adding a project can add it. `added`: this request did. `blocked`: left alone, and `detail` says why. */
      state: z.enum(["connected", "missing", "added", "blocked"]),
      detail: z.string().nullable(),
    }),
  ),
});
export type ClaudeCode = z.infer<typeof ClaudeCodeSchema>;

export const PROJECT_PROBLEMS = ["not-absolute", "not-found", "not-a-directory", "unreadable", "already-tracked", "inside-project", "too-broad", "invalid-config"] as const;

/** `POST API.inspectProject`: what tracking a folder would mean. Nothing is written. */
export const InspectProjectResponseSchema = z.object({
  /** True when the folder can be tracked. */
  ok: z.boolean(),
  /** The folder as it would be tracked: absolute, links resolved. As typed when it could not be resolved. */
  path: z.string(),
  name: z.string(),
  problem: z
    .object({
      code: z.enum(PROJECT_PROBLEMS),
      message: z.string(),
      /** `already-tracked`: the project it is tracked as. */
      projectId: ProjectIdSchema.nullable(),
      /** `inside-project`: the folder to track instead. */
      suggestion: z.string().nullable(),
    })
    .nullable(),
  /** Whether the folder is in a Git repository. */
  git: z.boolean(),
  /** Whether `.speckeeper/project.toml` is there already. It is then kept as it is. */
  configured: z.boolean(),
  specRoot: z.string(),
  /** Markdown files already under the spec root. */
  specFiles: z.int().min(0),
  /** The files setting it up would write, relative to the folder. Empty when everything is in place. */
  wouldWrite: z.array(z.string()),
  /** What is connected in Claude Code and what adding can connect. Null when it was not looked at. */
  claudeCode: ClaudeCodeSchema.nullable(),
  /** What can be done about a folder without Git. Null when it is in a repository, or when it was not looked at. */
  repository: RepositoryPlanSchema.nullable().default(null),
  /** Things worth knowing that do not stop it. */
  notes: z.array(z.string()),
});
export type InspectProjectResponse = z.infer<typeof InspectProjectResponseSchema>;

/** `POST API.addProject` and `POST API.setUp`. */
export const AddProjectResponseSchema = z.object({
  ok: z.literal(true),
  id: ProjectIdSchema,
  path: z.string(),
  name: z.string(),
  /** False when project.toml was there already. */
  created: z.boolean(),
  filesWritten: z.array(z.string()),
  warnings: z.array(z.string()),
  /** What connecting Claude Code did. Null when it was not asked for. */
  claudeCode: ClaudeCodeSchema.nullable(),
  /** What making the folder a repository did. Null when it was not asked for, or the folder was in one. */
  repository: RepositoryResultSchema.nullable().default(null),
});
export type AddProjectResponse = z.infer<typeof AddProjectResponseSchema>;

export const RemoveProjectRequestSchema = z.object({ id: ProjectIdSchema });
export const RemoveProjectResponseSchema = z.object({ ok: z.literal(true), removed: z.boolean() });

// ---------------------------------------------------------------------------
// Requirements as the workspace shows and changes them. Every action here is
// the function its CLI command and its MCP tool call (UI-01).

/** `GET API.requirements`. `model` is what `speckeeper requirements --json` prints for the same filters. */
export const RequirementsResponseSchema = z.object({
  revision: z.string(),
  model: RequirementsModelSchema,
  /** Every status tag of the registry and every one a rule has, each with how it reads beside a rule. */
  statuses: z.array(StatusInfoSchema),
  /** With `groupBy`: counts per value of that dimension over the requirements that matched. */
  grouped: RequirementGroupsSchema.nullable(),
  /** The documents a requirement can be added to. */
  documents: z.array(z.object({ id: z.string(), key: z.string(), title: z.string(), path: z.string(), writable: z.boolean(), rules: z.int().min(0) })),
  /** Where each listed requirement is in the reader, by address. */
  links: z.record(z.string(), z.object({ docKey: z.string(), ruleKey: z.string() })),
  specRoot: z.string(),
  /** False when the project is not in a Git repository: a change then cannot be undone with Git, and is only written with `acceptNoUndo`. */
  git: z.boolean(),
});
export type RequirementsResponse = z.infer<typeof RequirementsResponseSchema>;

/** A run that acted on a rule without changing its words: it cited code for it, cleared a citation or tagged it. */
export const ActionRunSchema = z.object({ runId: RunIdSchema, command: z.string(), startedAt: z.string(), outcome: RunOutcomeSchema, what: z.enum(["cited", "cleared", "tagged"]) });
export type ActionRun = z.infer<typeof ActionRunSchema>;

/** `GET API.requirement?address=`. */
export const RequirementResponseSchema = z.object({
  revision: z.string(),
  requirement: RequirementSchema.extend({
    /** Whether the cited code is committed now. Null when no code is cited. */
    codeState: z.enum(["committed", "working-tree", "unknown"]).nullable(),
    dispute: z.object({ status: z.enum(["open", "regression"]), commit: z.string(), after: z.string() }).nullable(),
  }),
  phrase: z.string(),
  /** The rule as the reader has it: cited lines and the runs that changed its words. Null when the two were read at different moments. */
  rule: RuleSchema.nullable(),
  docKey: z.string().nullable(),
  docTitle: z.string().nullable(),
  /** Runs that cited code for it, cleared a citation or tagged it, newest first, as far as their records exist. */
  actions: z.array(ActionRunSchema),
  git: z.boolean(),
});
export type RequirementResponse = z.infer<typeof RequirementResponseSchema>;

const oneLineText = z.string().min(1).max(2000);
const tagsInput = z.record(z.string().max(100), z.array(z.string().max(200)).max(50));

/** `POST API.addRequirement`: `speckeeper add <document> --text ... --example ...`. */
export const AddRequirementRequestSchema = z.object({
  document: z.string().min(1).max(100),
  id: z.string().min(1).max(100).optional(),
  prefix: z.string().min(1).max(100).optional(),
  text: oneLineText,
  examples: z.array(oneLineText).max(20),
  /** For a document that is created. */
  title: z.string().max(200).optional(),
  paths: z.array(z.string().max(1000)).max(50).optional(),
  tags: tagsInput.optional(),
  note: z.string().max(500).optional(),
  acceptNoUndo,
});
export type AddRequirementRequest = z.infer<typeof AddRequirementRequestSchema>;

export const AddRequirementResponseSchema = z.object({
  ok: z.boolean(),
  /** The new rule's address; null when nothing was added. */
  address: z.string().nullable(),
  documentId: z.string(),
  path: z.string(),
  documentCreated: z.boolean(),
  /** Why nothing was added; null when it was. */
  message: z.string().nullable(),
  notes: z.array(z.string()),
  ...written,
});
export type AddRequirementResponse = z.infer<typeof AddRequirementResponseSchema>;

const codeReference = z.object({ path: z.string().min(1).max(1000), lines: lineRange, quote: z.string().min(1).max(4000) });
const testReference = z.object({ path: z.string().min(1).max(1000), name: z.string().min(1).max(500) });
export const CitationProblemSchema = z.object({ reference: z.string(), kind: z.enum(["path", "range", "quote", "test"]), reason: z.string() });
export type CitationProblem = z.infer<typeof CitationProblemSchema>;

/** `POST API.checkCitations`: the check `implement` makes, with nothing recorded. */
export const CheckCitationsRequestSchema = z.object({ code: z.array(codeReference).max(50), tests: z.array(testReference).max(50) });
export const CheckCitationsResponseSchema = z.object({
  ok: z.boolean(),
  problems: z.array(CitationProblemSchema),
  /** HEAD when every cited code file is committed and unchanged there; null when one is only in the working tree, or without Git. */
  commit: z.string().nullable(),
});
export type CheckCitationsResponse = z.infer<typeof CheckCitationsResponseSchema>;

/** `POST API.implement`: `speckeeper implement <address> --code <path>:<lines> --quote <text> [--test <path>::<name>]`. */
export const ImplementRequestSchema = z.object({
  address: z.string().min(1).max(500),
  /** Replaces what was cited. Left out, the recorded citations stay and are checked again. */
  code: z.array(codeReference).min(1).max(50).optional(),
  /** Replaces what was named. Left out, the recorded tests stay. */
  tests: z.array(testReference).max(50).optional(),
  note: z.string().max(500).optional(),
  acceptNoUndo,
});
export type ImplementRequest = z.infer<typeof ImplementRequestSchema>;

export const ImplementResponseSchema = z.object({
  ok: z.boolean(),
  address: z.string(),
  outcome: z.enum(["recorded", "unchanged", "cleared", "refused"]),
  /** The rule's status afterwards; null when it was refused. `test-named` means a named test exists, never that it passes. */
  status: z.string().nullable(),
  phrase: z.string().nullable(),
  message: z.string().nullable(),
  /** Every reference that did not hold. Nothing is recorded while there is one. */
  problems: z.array(CitationProblemSchema),
  codeState: z.object({ committed: z.boolean(), commit: z.string().nullable() }).nullable(),
  ...written,
});
export type ImplementResponse = z.infer<typeof ImplementResponseSchema>;

/**
 * `POST API.markUncited`: `speckeeper implement [<address or document>]... --mark | --unmark` with the list's filters.
 * Marks rules implemented without citing code, or takes such marks back.
 */
export const MarkUncitedRequestSchema = z.object({
  implemented: z.boolean(),
  /** Rules by address and documents by ID. Left out with `all`: every rule the filter keeps. */
  targets: z.array(z.string().min(1).max(500)).max(200).optional(),
  all: z.boolean().optional(),
  /** The list's filters, as its query has them. */
  filter: z
    .object({
      status: z.array(z.string().max(100)).max(20).optional(),
      label: z.array(z.string().max(100)).max(20).optional(),
      origin: z.array(z.string().max(100)).max(20).optional(),
      document: z.array(z.string().max(200)).max(50).optional(),
      tag: z.array(z.string().max(400)).max(50).optional(),
      untagged: z.array(z.string().max(100)).max(20).optional(),
      text: z.string().max(500).optional(),
    })
    .optional(),
  note: z.string().max(500).optional(),
  acceptNoUndo,
});
export type MarkUncitedRequest = z.infer<typeof MarkUncitedRequestSchema>;

export const MarkUncitedResponseSchema = z.object({
  ok: z.boolean(),
  outcome: z.enum(["marked", "unmarked", "refused"]),
  changed: z.array(z.string()),
  skipped: z.array(z.object({ address: z.string(), reason: z.string() })),
  message: z.string().nullable(),
  ...written,
});
export type MarkUncitedResponse = z.infer<typeof MarkUncitedResponseSchema>;

/** `POST API.clearImplementation`. */
export const ClearImplementationRequestSchema = z.object({ address: z.string().min(1).max(500), note: z.string().max(500).optional(), acceptNoUndo });

/** `POST API.tagRequirements`: `speckeeper tag <targets> <key>=<value>... [--remove <key>] [--inherit <key>]`. */
export const TagRequestSchema = z.object({
  /** Rules by address, and documents by ID for the default of all their rules. */
  targets: z.array(z.string().min(1).max(500)).min(1).max(200),
  set: tagsInput.optional(),
  remove: z.array(z.string().max(100)).max(50).optional(),
  inherit: z.array(z.string().max(100)).max(50).optional(),
  acceptNoUndo,
});
export type TagRequest = z.infer<typeof TagRequestSchema>;

export const TagResponseSchema = z.object({
  ok: z.boolean(),
  results: z.array(z.object({ target: z.string(), outcome: z.enum(["tagged", "unchanged", "refused"]), tags: TagsSchema, message: z.string().nullable() })),
  message: z.string().nullable(),
  notes: z.array(z.string()),
  ...written,
});
export type TagResponse = z.infer<typeof TagResponseSchema>;

// ---------------------------------------------------------------------------
// Plans: the dated files in plans/ (src/plans/). Not to be confused with
// `GET API.plan`, which is what a run of `document` would do.

/** Over the distinct rules a plan names; the four counts add up to `total`. Worked out for each answer, never stored. */
export const PlanProgressSchema = z.object({
  total: z.int().min(0),
  implemented: z.int().min(0),
  unimplemented: z.int().min(0),
  stale: z.int().min(0),
  /** No longer in force, or not known. */
  missing: z.int().min(0),
});
export type PlanProgress = z.infer<typeof PlanProgressSchema>;

export const PlanSummarySchema = z.object({
  /** The file's name without `.md`. */
  name: z.string(),
  path: z.string(),
  title: z.string(),
  status: z.enum(["draft", "approved", "done"]).nullable(),
  written: z.string().nullable(),
  finished: z.string().nullable(),
  sliceCount: z.int().min(0),
  /** Slices fully cited whose decisions and domain model nobody has answered for. */
  unanswered: z.int().min(0),
  progress: PlanProgressSchema,
  /** What is not as a plan has it, in words. */
  problems: z.array(z.string()),
});
export type PlanSummary = z.infer<typeof PlanSummarySchema>;

/** `GET API.plans`. */
export const PlanListResponseSchema = z.object({ revision: z.string(), plans: z.array(PlanSummarySchema), notes: z.array(z.string()) });
export type PlanListResponse = z.infer<typeof PlanListResponseSchema>;

const planLink = z.object({ docKey: z.string(), ruleKey: z.string() }).nullable();

/** A rule a plan names, as the specification has it now. */
export const PlanRuleSchema = z.object({
  address: z.string(),
  state: z.enum(["in-force", "superseded", "retired", "unknown"]),
  text: z.string().nullable(),
  /** Null unless the rule is in force, as are `status` and `phrase`. */
  label: RequirementSchema.shape.label.nullable(),
  status: z.string().nullable(),
  phrase: z.string().nullable(),
  supersededBy: z.string().nullable(),
  problem: z.string().nullable(),
  /** Where it is in the reader, and where the rule that replaced it is. */
  link: planLink,
  supersededByLink: planLink,
});
export type PlanRule = z.infer<typeof PlanRuleSchema>;

const answerValue = z.enum(["recorded", "none"]);
/** What was answered for a slice's decisions and domain model. */
export const PlanAnswerSchema = z.object({ decisions: answerValue, domain: answerValue, time: z.string(), note: z.string().nullable() });

export const PlanSliceSchema = z.object({
  number: z.int().min(0).nullable(),
  title: z.string(),
  rules: z.array(PlanRuleSchema),
  /** How many of its distinct rules are implemented, of how many. */
  implemented: z.int().min(0),
  total: z.int().min(0),
  /** `unanswered`: every rule is implemented and nobody has answered. Null: nothing is asked yet, or the plan is done. */
  answer: z.union([PlanAnswerSchema, z.literal("unanswered")]).nullable(),
  /** Its other lines, such as Files and Approach. `name` null: text that names nothing. */
  details: z.array(z.object({ name: z.string().nullable(), rich: RichSchema })),
});
export type PlanSlice = z.infer<typeof PlanSliceSchema>;

/** `GET API.planDetail`. */
export const PlanDetailResponseSchema = z.object({
  revision: z.string(),
  plan: PlanSummarySchema.extend({ slices: z.array(PlanSliceSchema), /** The whole file; null when it could not be read. */ rich: RichSchema.nullable() }),
  notes: z.array(z.string()),
});
export type PlanDetailResponse = z.infer<typeof PlanDetailResponseSchema>;

// ---------------------------------------------------------------------------
// Files that may be cited. A path comes from the page, so it is checked like
// any citation: inside the project, not excluded, not ignored, not state.

/** `GET API.files?q=&limit=`. Names only: no file is opened. */
export const FileListResponseSchema = z.object({
  /** Paths relative to the project root, sorted, those whose name matches first. */
  files: z.array(z.string()),
  /** Files that matched before `limit` was applied. */
  total: z.int().min(0),
  /** False without Git: every file that is not excluded is listed. */
  git: z.boolean(),
});
export type FileListResponse = z.infer<typeof FileListResponseSchema>;

/** `GET API.file?path=`. Source code is untrusted text: it travels as plain strings and is drawn as text (PRV-05). */
export const FileResponseSchema = z.object({
  path: z.string(),
  lines: z.array(z.string()),
  /** Lines of the file. More than `lines.length` when it was too long to send whole. */
  total: z.int().min(0),
  truncated: z.boolean(),
  /** `clean`: as committed at HEAD. `modified` or `untracked`: only in the working tree. Null without Git. */
  state: z.enum(["clean", "modified", "untracked"]).nullable(),
});
export type FileResponse = z.infer<typeof FileResponseSchema>;

// ---------------------------------------------------------------------------
// Copying requirements into another folder (`speckeeper copy`)

export const DISPUTED_SIDES = ["hold", "as-written", "proposed"] as const;

/** `POST API.copyPreview` and `POST API.copy`. */
export const CopyRequestSchema = z.object({
  /** The destination folder: a full path, or one starting with ~/. Created when it does not exist. */
  to: z.string().min(1).max(4096),
  /** What becomes of a disputed rule: held back, taken as written, or replaced by what the dispute proposes. */
  disputed: z.enum(DISPUTED_SIDES).optional(),
  acceptNoUndo,
});
export type CopyRequest = z.infer<typeof CopyRequestSchema>;

export const CopyResponseSchema = z.object({
  /** False when it was refused, a document was skipped or a file could not be written. */
  ok: z.boolean(),
  outcome: z.enum(["copied", "dry-run", "nothing-to-copy", "declined", "refused"]),
  message: z.string().nullable(),
  source: z.object({ projectId: z.string(), commit: z.string() }),
  destination: z.object({
    projectRoot: z.string(),
    projectId: z.string().nullable(),
    specRoot: z.string(),
    /** True when the copy sets the folder up as a project (or, in a preview, would). */
    initialized: z.boolean(),
    initFiles: z.array(z.string()),
    /** Whether the folder exists now. */
    exists: z.boolean(),
    /** Whether it is in a Git repository. Without one the copy cannot be undone with Git, and is only made with `acceptNoUndo`. */
    git: z.boolean(),
    /** The tracked project this folder already is, if any. */
    tracked: ProjectIdSchema.nullable(),
  }),
  documents: z.array(
    z.object({
      id: z.string().nullable(),
      from: z.string(),
      to: z.string(),
      state: z.enum(["copied", "skipped"]),
      reason: z.string().nullable(),
      /** Rules in force that arrive, as addresses. All confirmed and not implemented. */
      rules: z.array(z.string()),
      wasObserved: z.array(z.string()),
    }),
  ),
  /** Disputed rules that are left behind. */
  held: z.array(z.object({ address: z.string(), text: z.string(), reason: z.string() })),
  /** Disputed rules taken as the dispute proposes. */
  replaced: z.array(z.object({ from: z.string(), to: z.string() })),
  /** Disputed rules of the source, so the page can offer the three choices. */
  disputedInSource: z.int().min(0),
  filesWritten: z.array(z.string()),
});
export type CopyResponse = z.infer<typeof CopyResponseSchema>;

// ---------------------------------------------------------------------------
// Session import (`speckeeper session`). The result quotes the session, so it
// is given once, as the answer to the request of the person who imported it:
// it is in no run record, no event and no other response (PRV-04).

/** `POST API.chooseFile`. */
export const ChooseFileResponseSchema = ChooseFolderResponseSchema;
export type ChooseFileResponse = z.infer<typeof ChooseFileResponseSchema>;

export const SessionImportRequestSchema = z.object({
  /** The export file: a full path, one starting with ~/, or one relative to the project. It is read on this machine. */
  file: z.string().min(1).max(4096),
  /** Attach the session to this commit instead of looking for one. */
  commit: z.string().min(1).max(200).regex(/^[^-\s][^\s]*$/).optional(),
  dryRun: z.boolean().optional(),
  model: z.string().min(1).max(100).optional(),
  allowDirty: z.boolean().optional(),
});
export type SessionImportRequest = z.infer<typeof SessionImportRequestSchema>;

const sessionUse = { address: z.string(), event: z.string(), bytes: z.tuple([z.int().min(0), z.int().min(0)]), /** The cited words, for the importer's own screen. */ quote: z.string() };
const sessionImport = z.object({
  session: z.string(),
  format: z.string(),
  events: z.int().min(0),
  byActor: z.object({ user: z.int().min(0), assistant: z.int().min(0), tool: z.int().min(0) }),
  added: z.int().min(0),
  known: z.int().min(0),
  duplicates: z.int().min(0),
  redactions: z.int().min(0),
  ignoredFields: z.array(z.string()),
  stored: z.string().nullable(),
});
const sessionMatch = z.object({
  branch: z.string().nullable(),
  explicit: z.boolean(),
  window: z.object({ from: z.string(), to: z.string() }).nullable(),
  /** Newest first, each with why it matches. */
  commits: z.array(z.object({ id: z.string(), subject: z.string(), time: z.string(), files: z.array(z.string()), basis: z.array(z.string()) })),
});

/** What the session did, with the cited words. */
export const SessionResultSchema = z.object({
  ok: z.boolean(),
  outcome: z.enum(["invalid-export", "no-match", "written", "unchanged", "dry-run", "declined", "offline", "not-analyzed", "failed", "cancelled"]),
  reason: z.string().nullable(),
  runId: z.string().nullable(),
  diagnostics: z.array(z.object({ path: z.string(), line: z.int(), message: z.string() })),
  import: sessionImport.nullable(),
  match: sessionMatch.nullable(),
  /** Observed rules now confirmed by what the user said. */
  confirmed: z.array(z.object(sessionUse)),
  /** Lines for a person to put under Rationale by hand. Shown here only. */
  rationale: z.array(z.object({ ...sessionUse, line: z.string() })),
  /** Attached to open disputes. */
  context: z.array(z.object(sessionUse)),
  cancelled: z.array(z.object({ ...sessionUse, kind: z.string(), reason: z.string() })),
  ignored: z.array(z.object({ ...sessionUse, kind: z.string(), reason: z.string() })),
  /** Statements whose citation did not hold. */
  rejected: z.array(z.object({ kind: z.string(), address: z.string().nullable(), reason: z.string() })),
  notAnalyzed: z.array(z.object({ what: z.string(), reason: z.string() })),
  errors: z.array(z.object({ message: z.string(), subject: z.string().nullable() })),
  filesWritten: z.array(z.string()),
  /** For a dry run: what it would have written. */
  diff: z.string(),
  model: z.string(),
  provider: z.string(),
});
export type SessionResult = z.infer<typeof SessionResultSchema>;

/**
 * `POST API.importSession`. `waiting`: the run has recorded what it would
 * send and waits for `API.answerSession`; nothing has been sent. Otherwise
 * `result` is there: the export could not be read, no commit matched, or
 * there was nothing to ask.
 */
export const SessionImportResponseSchema = z.object({
  ok: z.literal(true),
  waiting: z.boolean(),
  run: RunSummarySchema.nullable(),
  preview: OutboundPreviewSchema.nullable(),
  plan: z
    .object({
      import: sessionImport,
      match: sessionMatch,
      /** Rules asked about: those citing a file a matched commit changed. */
      rules: z.array(z.string()),
      /** Events that go to the model, by ID. Tool output never does. */
      sent: z.array(z.string()),
      toolEventsLeftOut: z.int().min(0),
      assistantEventsLeftOut: z.int().min(0),
    })
    .nullable(),
  notices: z.array(z.string()),
  result: SessionResultSchema.nullable(),
});
export type SessionImportResponse = z.infer<typeof SessionImportResponseSchema>;

/** `POST API.answerSession`: answers when the run is over. */
export const SessionAnswerResponseSchema = z.object({ ok: z.literal(true), result: SessionResultSchema });

// ---------------------------------------------------------------------------
// Agent access: the project's MCP server (`speckeeper mcp`)

/** `GET API.agentAccess`. Nothing is registered anywhere by reading it. */
export const AgentAccessResponseSchema = z.object({
  /**
   * The command that connects Claude Code to the MCP server for every folder (user scope), ready to paste into a
   * terminal. The server then acts on the project the session's folder belongs to, and on any other tracked project a call names.
   */
  userCommand: z.string(),
  /** The command that connects it for one folder only, with this project as the default whatever folder that is. */
  command: z.string(),
  /**
   * The same as argument lists, for other clients: the program and what follows it for the first form, and what to
   * add to those arguments for the second.
   */
  server: z.object({ command: z.string(), args: z.array(z.string()), projectArgs: z.array(z.string()) }),
  projectDir: z.string(),
  /** Why the command would not work; null when it would. */
  problem: z.string().nullable(),
  tools: z.array(z.object({ name: z.string(), title: z.string(), description: z.string(), writes: z.boolean() })),
  /** What no tool does, in sentences. */
  cannot: z.array(z.string()),
  /** The newest runs made through the MCP server. */
  runs: z.array(RunSummarySchema),
});
export type AgentAccessResponse = z.infer<typeof AgentAccessResponseSchema>;
