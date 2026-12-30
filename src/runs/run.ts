import type { SpecLocation } from "../documents/index.ts";
import { formatAddress } from "../documents/index.ts";
import { headCommit, openRepository } from "../git/index.ts";
import { acquireLock, applyChanges, writeFailed } from "../write/index.ts";
import type { EvidenceRejection, PlannedDocument, ProjectLock, WriteOptions, WriteRequest, WriteSummary } from "../write/index.ts";
import { RunRecordSchema, emptyWrite } from "./schema.ts";
import type { OutboundPreview, RunAgent, RunDocument, RunOutcome, RunProgress, RunRecord, RunTrigger, RunUsage, RunWrite, TouchedRule } from "./schema.ts";
import { scrubber } from "./scrub.ts";
import type { Scrubber } from "./scrub.ts";
import { clearCancel, isCancelRequested, newRunId, saveRecord } from "./store.ts";

/** Thrown inside a run once someone has asked it to stop. Let it pass: `withRun` records the run as cancelled. */
export class RunCancelledError extends Error {
  constructor() {
    super("the run was cancelled; nothing more was written");
  }
}

export interface RunStart {
  readonly command: string;
  /** What it was asked, as it would be typed. Absolute paths are made relative; leave secrets out. */
  readonly args?: readonly string[];
  readonly trigger?: RunTrigger;
  /** A lock already held. The run then leaves it held when it ends. */
  readonly lock?: ProjectLock | undefined;
  /** Replaces secrets in everything recorded except the diff, which holds only what is in the specs already (PRV-01). */
  readonly redact?: ((text: string) => string) | undefined;
  readonly now?: (() => Date) | undefined;
}

export type EndOutcome = Exclude<RunOutcome, "running" | "interrupted">;

/** What one or more model calls used. Leave out what the provider did not say: it is then unknown, not zero. */
export interface UsageReport {
  /** Requests that went to a provider, failed ones included. Default 1; a replayed response is 0. */
  readonly requests?: number;
  readonly inputTokens?: number | null | undefined;
  readonly outputTokens?: number | null | undefined;
  readonly cacheReadTokens?: number | null | undefined;
  readonly cacheWriteTokens?: number | null | undefined;
  readonly costUsd?: number | null | undefined;
  readonly costBasis?: RunUsage["costBasis"] | undefined;
}

export type RunWriteOptions = Omit<WriteOptions, "command" | "dryRun" | "lock" | "beforeWrite" | "now" | "recordOwnWrites">;

const CANCEL_POLL_MS = 200;
const nowhere: RunUsage = {
  requests: 0,
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  costUsd: null,
  costAtLeastUsd: null,
  costBasis: null,
};

/**
 * One run of a writing command, from start to finish. It holds the project's
 * lock throughout, and every method that reports something has saved it to
 * the record when it returns. Call them per document or step, not per token.
 */
export class Run {
  readonly location: SpecLocation;
  readonly lock: ProjectLock;
  /** Aborted when cancellation is noticed. Give it to provider requests. */
  readonly signal: AbortSignal;
  #record: RunRecord;
  readonly #scrub: Scrubber;
  readonly #now: () => Date;
  readonly #abort = new AbortController();
  readonly #ownsLock: boolean;
  readonly #timer: NodeJS.Timeout;
  #usageReported = false;
  #declined = false;

  private constructor(location: SpecLocation, lock: ProjectLock, start: RunStart, revision: string) {
    this.location = location;
    this.lock = lock;
    this.signal = this.#abort.signal;
    this.#ownsLock = start.lock === undefined;
    this.#scrub = scrubber(location.projectRoot, start.redact);
    this.#now = start.now ?? (() => new Date());
    const time = this.#now();
    this.#record = RunRecordSchema.parse({
      schema: 1,
      id: newRunId(time),
      command: start.command,
      args: (start.args ?? []).map(this.#scrub.path),
      trigger: start.trigger ?? "manual",
      outcome: "running",
      outcomeReason: null,
      startedAt: time.toISOString(),
      endedAt: null,
      process: { pid: process.pid, lock: lock.token },
      revision,
      commitRange: null,
      provider: null,
      model: null,
      usage: null,
      preview: null,
      progress: null,
      cancelRequestedAt: null,
      documents: [],
      write: emptyWrite(),
      touched: [],
      notAnalyzed: [],
      errors: [],
      diff: "",
      pendingWrite: null,
    } satisfies RunRecord);
    saveRecord(location, this.#record);
    this.#timer = setInterval(() => {
      try {
        void this.cancelRequested;
      } catch {
        // Noticed again at the run's next check.
      }
    }, CANCEL_POLL_MS);
  }

  /**
   * Takes the lock and saves the record as running. Throws `LockHeldError`,
   * and leaves no record, when another command is at work: this one never ran.
   * Prefer `withRun`, which cannot forget to end the run.
   */
  static async start(location: SpecLocation, start: RunStart): Promise<Run> {
    if (start.lock && (!start.lock.isHeld() || start.lock.projectRoot !== location.projectRoot)) throw new Error("the lock given is not held for this project");
    const lock = start.lock ?? acquireLock(location, start.command);
    try {
      return new Run(location, lock, start, await headCommit(await openRepository(location.projectRoot)));
    } catch (e) {
      if (!start.lock) lock.release();
      throw e;
    }
  }

  get id(): string {
    return this.#record.id;
  }

  /** The record as saved. */
  get record(): RunRecord {
    return this.#record;
  }

  get finished(): boolean {
    return this.#record.outcome !== "running";
  }

  #save(patch: Partial<RunRecord>): void {
    if (this.finished) throw new Error("the run has ended");
    const { diff, pendingWrite, ...rest } = patch;
    const next = RunRecordSchema.parse({
      ...this.#record,
      ...this.#scrub.deep(rest),
      ...(diff === undefined ? {} : { diff }),
      ...(pendingWrite === undefined ? {} : { pendingWrite }),
    });
    saveRecord(this.location, next);
    this.#record = next;
  }

  /** Says what the run is doing. `done` of `total` when it can be counted. */
  step(step: string, more: Partial<Omit<RunProgress, "step">> = {}): void {
    this.#save({ progress: { step, detail: more.detail ?? null, done: more.done ?? null, total: more.total ?? null } });
  }

  /** Adds documents to the run's list, or updates those with the same path. Fields left out keep their value. */
  documents(...changes: (Pick<RunDocument, "path"> & Partial<RunDocument>)[]): void {
    const list = [...this.#record.documents];
    for (const change of changes) {
      const path = this.#scrub.path(change.path);
      const at = list.findIndex((d) => d.path === path);
      const next = { ...(list[at] ?? { id: null, state: "pending" as const, message: null }), ...change, path };
      if (at < 0) list.push(next);
      else list[at] = next;
    }
    this.#save({ documents: list });
  }

  /** Gives a listed document the path it turned out to have, such as one the model chose. Its other fields stay. */
  renameDocument(from: string, to: string): void {
    const [was, now] = [this.#scrub.path(from), this.#scrub.path(to)];
    const at = this.#record.documents.findIndex((d) => d.path === was);
    if (at < 0 || was === now) return;
    const list = this.#record.documents.filter((d, i) => i === at || d.path !== now);
    this.#save({ documents: list.map((d) => (d.path === was ? { ...d, path: now } : d)) });
  }

  /** The commits this run analyzes. */
  commitRange(from: string | null, to: string): void {
    this.#save({ commitRange: { from, to } });
  }

  /** Names the model before it is called. Usage is unknown from here until it is reported. */
  model(provider: string, model: string): void {
    this.#save({ provider, model, usage: this.#record.usage ?? nowhere });
  }

  /** Adds what a model call used, also for a call that failed. */
  addUsage(report: UsageReport): void {
    const before = this.#record.usage ?? nowhere;
    const first = !this.#usageReported;
    const add = (total: number | null, more: number | null | undefined): number | null =>
      more === null || more === undefined ? null : first ? more : total === null ? null : total + more;
    const cost = report.costUsd ?? null;
    const known = before.costAtLeastUsd;
    const basis = cost === null ? null : (report.costBasis ?? "billed");
    this.#save({
      usage: {
        requests: before.requests + (report.requests ?? 1),
        inputTokens: add(before.inputTokens, report.inputTokens),
        outputTokens: add(before.outputTokens, report.outputTokens),
        cacheReadTokens: add(before.cacheReadTokens, report.cacheReadTokens),
        cacheWriteTokens: add(before.cacheWriteTokens, report.cacheWriteTokens),
        costUsd: add(before.costUsd, cost),
        costAtLeastUsd: cost === null ? known : (known ?? 0) + cost,
        // A sum with an estimate in it is an estimate.
        costBasis: basis === "estimated" || before.costBasis === "estimated" ? "estimated" : (basis ?? before.costBasis),
      },
    });
    this.#usageReported = true;
  }

  /** What an agent working by itself has done so far. */
  agent(agent: RunAgent): void {
    this.#save({ agent });
  }

  /** What would be sent, before the first request; again with the approval once it is given. */
  preview(preview: OutboundPreview): void {
    this.#save({ preview });
  }

  /** Something that could not be looked at. The run may go on. */
  notAnalyzed(what: string, reason: string): void {
    this.#save({ notAnalyzed: [...this.#record.notAnalyzed, { what: this.#scrub.path(what), reason: this.#scrub.message(reason) }] });
  }

  /** `notAnalyzed` for many things in one save, such as every file a survey could not read. */
  notAnalyzedAll(items: readonly { readonly what: string; readonly reason: string }[]): void {
    if (items.length === 0) return;
    this.#save({ notAnalyzed: [...this.#record.notAnalyzed, ...items.map((i) => ({ what: this.#scrub.path(i.what), reason: this.#scrub.message(i.reason) }))] });
  }

  /** What an import read of the source it was to document (NEW-16). Said once, just before the run ends. */
  coverage(coverage: { readonly files: number; readonly read: number; readonly unread: readonly { readonly path: string; readonly reason: string }[] }): void {
    this.#save({ coverage: { files: coverage.files, read: coverage.read, unread: coverage.unread.map((u) => ({ path: this.#scrub.path(u.path), reason: this.#scrub.message(u.reason) })) } });
  }

  /** Something that went wrong. The run may go on, and ends as failed unless told otherwise. */
  error(message: string, subject: string | null = null): void {
    this.#save({ errors: [...this.#record.errors, { message: this.#scrub.message(message), subject: subject === null ? null : this.#scrub.path(subject) }] });
  }

  /** Rules a write of this run moved to another document: each new address with the one it had. */
  moved(pairs: readonly { readonly from: string; readonly to: string }[]): void {
    if (pairs.length === 0) return;
    this.#save({ touched: [...this.#record.touched, ...pairs.map(({ from, to }): TouchedRule => ({ address: to, change: "moved", other: from }))] });
  }

  /** Rules whose label somebody changed in the file, which this run adopted: each as confirmed, observed or disputed now. */
  marked(changes: readonly { readonly address: string; readonly to: string }[]): void {
    const touched = changes.flatMap(({ address, to }): TouchedRule[] => (to === "confirmed" || to === "observed" || to === "disputed" ? [{ address, change: to, other: null }] : []));
    if (touched.length > 0) this.#save({ touched: [...this.#record.touched, ...touched] });
  }

  /** Proposals dropped before any write. Do not also pass them to `apply`. */
  rejectEvidence(rejected: readonly EvidenceRejection[]): void {
    const { write } = this.#record;
    this.#save({ write: { ...write, evidenceRejected: [...write.evidenceRejected, ...rejected] } });
  }

  /** Asks this run to stop, as `requestCancel` does from elsewhere. */
  cancel(): void {
    if (this.#record.cancelRequestedAt === null) this.#save({ cancelRequestedAt: this.#now().toISOString() });
    this.#abort.abort(new RunCancelledError());
  }

  /** Looks for a request to stop. */
  get cancelRequested(): boolean {
    if (!this.signal.aborted && !this.finished && isCancelRequested(this.location, this.id)) this.cancel();
    return this.signal.aborted;
  }

  /** Call between documents and before each request. `apply` does it by itself. */
  throwIfCancelled(): void {
    if (this.cancelRequested) throw new RunCancelledError();
  }

  /**
   * Writes changes and adds what was done to the record. The only way a
   * command changes a spec. The intended diff is saved before the first file
   * is touched, so a run killed half way still accounts for its changes.
   */
  async apply(request: WriteRequest, options: RunWriteOptions = {}): Promise<WriteSummary> {
    this.throwIfCancelled();
    const started = this.#record.progress === null;
    if (started) this.step("Writing files");
    const { confirm } = options;
    let planned: readonly PlannedDocument[] = [];
    const summary = await applyChanges(this.location, request, {
      ...options,
      ...(confirm ? { confirm: (diff: string) => this.#whileAsking(() => confirm(diff)) } : {}),
      command: this.#record.command,
      lock: this.lock,
      now: this.#now,
      recordOwnWrites: true,
      beforeWrite: (intended, documents) => {
        this.throwIfCancelled();
        planned = documents;
        this.#save({ pendingWrite: { files: [...intended.filesWritten], touched: touchedRules(intended), diff: intended.diff } });
      },
    });
    this.#attach(summary, planned);
    return summary;
  }

  /**
   * What `apply` would write, as a dry-run summary with its diff. Writes
   * nothing and adds nothing to the record: for `--dry-run` in a command that
   * needs a run all the same, because it calls a model.
   */
  async wouldApply(request: WriteRequest, options: Omit<RunWriteOptions, "yes" | "confirm"> = {}): Promise<WriteSummary> {
    this.throwIfCancelled();
    return applyChanges(this.location, request, { ...options, command: this.#record.command, now: this.#now, dryRun: true });
  }

  async #whileAsking(ask: () => Promise<boolean>): Promise<boolean> {
    const before = this.#record.progress;
    this.step("Waiting for a person to confirm the change");
    const answer = await ask();
    this.#save({ progress: before });
    return answer;
  }

  #attach(summary: WriteSummary, planned: readonly PlannedDocument[]): void {
    const declined = summary.outcome === "declined";
    this.#declined ||= declined;
    const failures = declined || !writeFailed(summary) ? [] : summary.filesSkipped.filter((f) => f.reason !== "uncommitted-changes");
    // Nothing a declined summary lists as written was written.
    const done = declined ? { ...summary, filesWritten: [], rules: { ...emptyWrite().rules, skipped: summary.rules.skipped }, evidenceRepaired: [], diff: "" } : summary;
    const written = new Set(done.filesWritten);
    const documents = [...this.#record.documents];
    const mark = (path: string, state: RunDocument["state"], message: string | null, id?: string): void => {
      const at = documents.findIndex((d) => d.path === path);
      const next = { path, id: id ?? documents[at]?.id ?? null, state, message };
      if (at < 0) documents.push(next);
      else documents[at] = next;
    };
    const skipped = new Map(summary.filesSkipped.map((f) => [f.path, f.message]));
    for (const { path, id } of planned) if (!skipped.has(path)) mark(path, "written", null, id);
    for (const [path, message] of skipped) if (path.startsWith(`${this.location.specRoot}/`) && !written.has(path)) mark(path, "skipped", message);
    this.#save({
      write: addWrite(this.#record.write, done),
      touched: [...this.#record.touched, ...touchedRules(done)],
      diff: this.#record.diff + done.diff,
      errors: [...this.#record.errors, ...failures.map((f) => ({ message: this.#scrub.message(f.message), subject: this.#scrub.path(f.path) }))],
      documents,
      pendingWrite: null,
    });
  }

  /**
   * Ends the run and releases its lock. Without an outcome it is worked out:
   * declined when a write was, failed when there are errors, else succeeded.
   */
  finish(outcome?: EndOutcome, reason: string | null = null): void {
    const record = this.#record;
    const own: [EndOutcome, string | null] =
      this.#declined && record.write.filesWritten.length === 0
        ? ["declined", "the change was not confirmed"]
        : record.errors.length > 0 || record.pendingWrite !== null
          ? ["failed", null]
          : ["succeeded", null];
    const [end, why] = outcome === undefined ? own : [outcome, reason];
    // Nothing is left looking as if it were still to come.
    const left = end === "cancelled" ? "cancelled" : end === "declined" ? "skipped" : "not-analyzed";
    try {
      this.#save({
        outcome: end,
        outcomeReason: why === null ? null : this.#scrub.message(why),
        endedAt: this.#now().toISOString(),
        documents: record.documents.map((d) => (d.state === "pending" || d.state === "running" ? { ...d, state: left } : d)),
      });
    } finally {
      this.close();
    }
  }

  /** Lets go of the lock and the timer. A run closed without `finish` reads as interrupted. */
  close(): void {
    clearInterval(this.#timer);
    clearCancel(this.location, this.id);
    if (this.#ownsLock) this.lock.release();
  }
}

/**
 * Runs a command's work as a recorded run. When `work` returns, the run is
 * finished if it was not already; when it throws, it is recorded as cancelled
 * or failed and the error passed on.
 */
export async function withRun<T>(location: SpecLocation, start: RunStart, work: (run: Run) => Promise<T>): Promise<T> {
  const run = await Run.start(location, start);
  try {
    const result = await work(run);
    if (!run.finished) run.finish();
    return result;
  } catch (e) {
    try {
      if (!run.finished) {
        // An aborted request throws its own error; what it means is the same.
        if (e instanceof RunCancelledError || (run.signal.aborted && e instanceof Error && e.name === "AbortError")) run.finish("cancelled", "stopped on request");
        else {
          run.error(e instanceof Error ? e.message : String(e));
          run.finish("failed");
        }
      }
    } catch {
      // The first error is the one to report. The record then reads as interrupted.
    }
    throw e;
  } finally {
    run.close();
  }
}

export interface RecordedWrite extends RunWriteOptions, Pick<RunStart, "args" | "trigger" | "lock" | "redact" | "now"> {
  readonly command: string;
  readonly dryRun?: boolean | undefined;
  /**
   * A run under way that this write is a part of, such as an import. It then
   * goes into that run's record, under its lock, clock and redaction, and
   * leaves ending the run to whoever started it, whatever became of the write.
   */
  readonly run?: Run | undefined;
  /** Called with the outcome of the write, to report errors only the command can see. */
  readonly review?: (summary: WriteSummary, run: Run) => void;
}

/**
 * A run that is one write: what `confirm`, `reject`, `new` and `check --fix`
 * do. A dry run, and a request that asks for nothing, change nothing and
 * leave no record.
 */
export async function applyAsRun(location: SpecLocation, request: WriteRequest, options: RecordedWrite): Promise<WriteSummary> {
  const { command, args, trigger, lock, redact, now, dryRun, run: joined, review, ...write } = options;
  if (dryRun || (request.documents.length === 0 && !request.dropOrphanEvidence)) {
    return applyChanges(location, request, { ...write, ...(now ? { now } : {}), command, dryRun: true });
  }
  if (joined) {
    const summary = await joined.apply(request, write);
    review?.(summary, joined);
    return summary;
  }
  return withRun(location, { command, ...(args ? { args } : {}), ...(trigger ? { trigger } : {}), lock, redact, now }, async (run) => {
    const summary = await run.apply(request, write);
    review?.(summary, run);
    return summary;
  });
}

/** The rules a write changed, one entry per change. */
export function touchedRules(summary: Pick<WriteSummary, "rules" | "evidenceRepaired">): TouchedRule[] {
  const { rules } = summary;
  const each = (addresses: readonly string[], change: TouchedRule["change"]): TouchedRule[] => addresses.map((address) => ({ address, change, other: null }));
  return [
    ...rules.allocated.map(({ from, to }): TouchedRule => ({ address: to, change: "allocated", other: from })),
    ...each(rules.added, "added"),
    ...each(rules.rewritten, "rewritten"),
    ...each(rules.confirmed, "confirmed"),
    ...each(rules.observed, "observed"),
    ...each(rules.disputed, "disputed"),
    ...rules.superseded.flatMap(({ from, to }): TouchedRule[] => [
      { address: from, change: "superseded", other: to },
      { address: to, change: "replacement", other: from },
    ]),
    ...each(rules.retired, "retired"),
    ...each(rules.removed, "removed"),
    ...summary.evidenceRepaired.flatMap((r) => (r.ruleId === null ? [] : each([formatAddress(r.documentId, r.ruleId)], "evidence-repaired"))),
  ];
}

function addWrite(total: RunWrite, more: Omit<WriteSummary, "outcome" | "revision">): RunWrite {
  const once = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];
  const { rules: r } = total;
  const { rules: m } = more;
  return {
    filesWritten: once(total.filesWritten, more.filesWritten),
    filesSkipped: [...total.filesSkipped, ...more.filesSkipped],
    rules: {
      added: once(r.added, m.added),
      rewritten: once(r.rewritten, m.rewritten),
      retired: once(r.retired, m.retired),
      removed: once(r.removed, m.removed),
      superseded: [...r.superseded, ...m.superseded],
      confirmed: once(r.confirmed, m.confirmed),
      disputed: once(r.disputed, m.disputed),
      observed: once(r.observed, m.observed),
      allocated: [...r.allocated, ...m.allocated],
      skipped: [...r.skipped, ...m.skipped],
      ...(r.tagged || m.tagged ? { tagged: once(r.tagged ?? [], m.tagged ?? []) } : {}),
      ...(r.cut || m.cut ? { cut: once(r.cut ?? [], m.cut ?? []) } : {}),
      ...(r.prose || m.prose ? { prose: once(r.prose ?? [], m.prose ?? []) } : {}),
    },
    evidenceRejected: [...total.evidenceRejected, ...more.evidenceRejected],
    evidenceRepaired: [...total.evidenceRepaired, ...more.evidenceRepaired],
  };
}
