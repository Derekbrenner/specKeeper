/**
 * Run records (REV-07, UI-05, SEE-01): what one run of a writing command was
 * asked, did, cost and wrote. Browser-safe: imports nothing but Zod.
 *
 * Null always means "not known" or "does not apply", never zero.
 */
import { z } from "zod";

/** Start time to the millisecond and six random digits: sorts by age, and is a safe file name. */
export const RUN_ID_PATTERN = /^\d{8}T\d{9}Z-[0-9a-f]{6}$/;
export const RunIdSchema = z.string().regex(RUN_ID_PATTERN);

/**
 * - `running`: at work now, holding the project's lock.
 * - `succeeded`: did all it was asked, which may have been nothing.
 * - `failed`: some or all of it was not done; `errors` says what. What was written is in `write` all the same.
 * - `cancelled`: stopped on request and wrote nothing after that.
 * - `declined`: a person was asked and did not agree to the write or to what would be sent.
 * - `not-analyzed`: the range or code could not be looked at (GIT-08). Never to be shown as clean.
 * - `paused`: an automatic run that did not start its work, such as over the daily limit (UI-09).
 * - `interrupted`: its process died. Never stored: readers work it out from the lock.
 */
export const RUN_OUTCOMES = ["running", "succeeded", "failed", "cancelled", "declined", "not-analyzed", "paused", "interrupted"] as const;
export const RunOutcomeSchema = z.enum(RUN_OUTCOMES);
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;

export const RUN_TRIGGERS = ["manual", "automatic"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

const count = z.int().min(0);
const move = z.object({ from: z.string(), to: z.string() });

/** The `WriteSummary` of `applyChanges`, added up over the run, without outcome, revision and diff. */
export const RunWriteSchema = z.object({
  /** Files actually written, each once. */
  filesWritten: z.array(z.string()),
  filesSkipped: z.array(z.object({ path: z.string(), reason: z.string(), message: z.string() })),
  rules: z.object({
    added: z.array(z.string()),
    rewritten: z.array(z.string()),
    retired: z.array(z.string()),
    /** Rejected by a person. */
    removed: z.array(z.string()),
    superseded: z.array(move),
    confirmed: z.array(z.string()),
    disputed: z.array(z.string()),
    observed: z.array(z.string()),
    allocated: z.array(move),
    skipped: z.array(z.object({ documentId: z.string(), ruleId: z.string(), reason: z.string(), message: z.string() })),
    /** Rules, and documents by their ID, whose tags were changed. Absent when there are none. */
    tagged: z.array(z.string()).optional(),
    /** Rules taken out of their document to go on in another. Absent when there are none. */
    cut: z.array(z.string()).optional(),
    /** Prose sections and front matter written, as `document: heading`. Absent when there are none. */
    prose: z.array(z.string()).optional(),
  }),
  evidenceRejected: z.array(z.object({ rule: z.string(), reason: z.string() })),
  evidenceRepaired: z.array(z.object({ documentId: z.string(), ruleId: z.string().nullable(), kind: z.string(), message: z.string() })),
});
export type RunWrite = z.infer<typeof RunWriteSchema>;

export const RULE_CHANGES = [
  "added",
  "rewritten",
  "retired",
  "removed",
  /** Replaced; `other` is the replacement. */
  "superseded",
  /** Added as the replacement of `other`. */
  "replacement",
  "confirmed",
  "disputed",
  "observed",
  /** Given its number; `other` is the bare tag it had. */
  "allocated",
  /** Its evidence was brought in line with the Markdown; the rule did not change. */
  "evidence-repaired",
  /** Moved here from another document; `other` is the address it had. */
  "moved",
] as const;
export const TouchedRuleSchema = z.object({ address: z.string(), change: z.enum(RULE_CHANGES), other: z.string().nullable() });
export type TouchedRule = z.infer<typeof TouchedRuleSchema>;

/**
 * Calls to a model, added up. A null total is unknown: one call that did not
 * report it makes the whole total unknown.
 */
export const RunUsageSchema = z.object({
  /** Requests sent to a provider. A replayed response is none. */
  requests: count,
  inputTokens: count.nullable(),
  outputTokens: count.nullable(),
  cacheReadTokens: count.nullable(),
  cacheWriteTokens: count.nullable(),
  costUsd: z.number().min(0).nullable(),
  /** The part of the cost that is known, for a spend limit; null when none is. Equal to `costUsd` when that is known. */
  costAtLeastUsd: z.number().min(0).nullable(),
  /** `billed`: charged per request. `estimated`: list price of work a subscription covers, or a guess. */
  costBasis: z.enum(["billed", "estimated"]).nullable(),
});
export type RunUsage = z.infer<typeof RunUsageSchema>;

/** What would leave the machine, shown before the first request (PRV-02, UI-08). Never the content itself. */
export const OutboundPreviewSchema = z.object({
  items: z.array(
    z.object({
      path: z.string(),
      kind: z.enum(["file", "hunk"]),
      /** Lines sent, 1-based and inclusive; null for the whole file. */
      lines: z.tuple([z.int().min(1), z.int().min(1)]).nullable(),
      bytes: count.nullable(),
      /** Secrets replaced before sending. */
      redactions: count,
    }),
  ),
  estimatedTokens: count.nullable(),
  estimatedCostUsd: z.number().min(0).nullable(),
  approval: z.enum(["pending", "approved", "declined", "not-required"]),
});
export type OutboundPreview = z.infer<typeof OutboundPreviewSchema>;

export const RunAgentSchema = z.object({
  turns: count.nullable(),
  /** Calls by tool name, refused ones included. */
  toolCalls: z.record(z.string(), count),
  /** Calls the permission rules refused, as `Tool path`. */
  refused: z.array(z.string()),
  /** The runs its tool calls recorded, oldest first. */
  runs: z.array(z.string()),
});
export type RunAgent = z.infer<typeof RunAgentSchema>;

export const DOCUMENT_STATES = ["pending", "running", "written", "unchanged", "skipped", "failed", "not-analyzed", "cancelled"] as const;
/** One document the run deals with. `path` identifies it; the ID may not be known yet. */
export const RunDocumentSchema = z.object({
  path: z.string(),
  id: z.string().nullable(),
  state: z.enum(DOCUMENT_STATES),
  message: z.string().nullable(),
});
export type RunDocument = z.infer<typeof RunDocumentSchema>;

export const RunProgressSchema = z.object({
  /** What it is doing, for people: `Reading src/combat`. */
  step: z.string(),
  detail: z.string().nullable(),
  done: count.nullable(),
  total: count.nullable(),
});
export type RunProgress = z.infer<typeof RunProgressSchema>;

export const RunRecordSchema = z.object({
  schema: z.literal(1),
  id: RunIdSchema,
  command: z.string().min(1),
  /** As typed, without secrets and with paths relative to the project. */
  args: z.array(z.string()),
  trigger: z.enum(RUN_TRIGGERS),
  outcome: RunOutcomeSchema,
  /** Why, for any outcome that needs saying. */
  outcomeReason: z.string().nullable(),
  startedAt: z.iso.datetime(),
  /** Null while running, and for an interrupted run, whose end nobody saw. */
  endedAt: z.iso.datetime().nullable(),
  /** The process at work, and its lock, by which readers tell a live run from an interrupted one. */
  process: z.object({ pid: z.int().positive(), lock: z.string() }),
  /** HEAD when the run started, or "unknown". */
  revision: z.string(),
  /** The commits analyzed. Null for a command that has none. `from` is null for a first baseline. */
  commitRange: z.object({ from: z.string().nullable(), to: z.string() }).nullable(),
  /** Such as `replay`, `anthropic` or `claude-code`. Null with `model` when the command calls no model. */
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** Null when no model is involved, so there is no cost to speak of. */
  usage: RunUsageSchema.nullable(),
  preview: OutboundPreviewSchema.nullable(),
  /** For a run in which an agent worked by itself (`describe`): how long, and which tools it called how often. Absent for every other run. */
  agent: RunAgentSchema.optional(),
  progress: RunProgressSchema.nullable(),
  /** When someone asked for it to stop. The outcome says whether it did. */
  cancelRequestedAt: z.iso.datetime().nullable(),
  documents: z.array(RunDocumentSchema),
  write: RunWriteSchema,
  /** Every rule changed, in order. A rule can be here twice, once per change. */
  touched: z.array(TouchedRuleSchema),
  /** What could not be looked at, even in a run that otherwise succeeded (GIT-08). */
  notAnalyzed: z.array(z.object({ what: z.string(), reason: z.string() })),
  errors: z.array(z.object({ message: z.string(), subject: z.string().nullable() })),
  /** The exact diff written so far, evidence files included. */
  diff: z.string(),
  /**
   * Recorded just before files are written and cleared once `write` and `diff`
   * hold the result. On a run that has ended: it stopped in the middle of
   * this write, and some of it may be on disk.
   */
  pendingWrite: z.object({ files: z.array(z.string()), touched: z.array(TouchedRuleSchema), diff: z.string() }).nullable(),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

export const RunCountsSchema = z.object({
  filesWritten: count,
  filesSkipped: count,
  rulesAdded: count,
  rulesRewritten: count,
  rulesRetired: count,
  rulesRemoved: count,
  rulesSuperseded: count,
  rulesConfirmed: count,
  idsAllocated: count,
  disputesRaised: count,
  evidenceRejected: count,
  evidenceRepaired: count,
  errors: count,
});
export type RunCounts = z.infer<typeof RunCountsSchema>;

const derived = {
  /** Null while running and for an interrupted run. */
  durationMs: count.nullable(),
  counts: RunCountsSchema,
};

/** A record as lists carry it: without its diffs. */
export const RunSummarySchema = RunRecordSchema.omit({ diff: true, pendingWrite: true }).extend({ ...derived, hasDiff: z.boolean() });
export type RunSummary = z.infer<typeof RunSummarySchema>;

/** A whole record with the figures a view needs. */
export const RunDetailSchema = RunRecordSchema.extend(derived);
export type RunDetail = z.infer<typeof RunDetailSchema>;

function derive(record: RunRecord): Pick<RunDetail, "durationMs" | "counts"> {
  const { write } = record;
  const { rules } = write;
  return {
    durationMs: record.endedAt === null ? null : Math.max(0, Date.parse(record.endedAt) - Date.parse(record.startedAt)),
    counts: {
      filesWritten: write.filesWritten.length,
      filesSkipped: write.filesSkipped.length,
      rulesAdded: rules.added.length,
      rulesRewritten: rules.rewritten.length,
      rulesRetired: rules.retired.length,
      rulesRemoved: rules.removed.length,
      rulesSuperseded: rules.superseded.length,
      rulesConfirmed: rules.confirmed.length,
      idsAllocated: rules.allocated.length,
      disputesRaised: rules.disputed.length,
      evidenceRejected: write.evidenceRejected.length,
      evidenceRepaired: write.evidenceRepaired.length,
      errors: record.errors.length,
    },
  };
}

export const runDetail = (record: RunRecord): RunDetail => ({ ...record, ...derive(record) });

export function runSummary(record: RunRecord): RunSummary {
  const { diff, pendingWrite, ...rest } = record;
  return { ...rest, ...derive(record), hasDiff: diff !== "" || pendingWrite !== null };
}

export const emptyWrite = (): RunWrite => ({
  filesWritten: [],
  filesSkipped: [],
  rules: { added: [], rewritten: [], retired: [], removed: [], superseded: [], confirmed: [], disputed: [], observed: [], allocated: [], skipped: [] },
  evidenceRejected: [],
  evidenceRepaired: [],
});

/** One run's effect on one rule (UI-07). */
export interface RuleHistoryEntry {
  readonly runId: string;
  readonly command: string;
  readonly trigger: RunTrigger;
  readonly startedAt: string;
  readonly change: TouchedRule["change"];
  readonly other: string | null;
}

/** Per rule address, what the given runs did to it, in the order the runs are given. */
export function ruleHistory(runs: Iterable<Pick<RunRecord, "id" | "command" | "trigger" | "startedAt" | "touched">>): Map<string, RuleHistoryEntry[]> {
  const history = new Map<string, RuleHistoryEntry[]>();
  for (const { id, command, trigger, startedAt, touched } of runs) {
    for (const { address, change, other } of touched) {
      const entries = history.get(address) ?? [];
      entries.push({ runId: id, command, trigger, startedAt, change, other });
      history.set(address, entries);
    }
  }
  return history;
}
