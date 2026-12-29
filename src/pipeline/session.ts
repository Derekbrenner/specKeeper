/**
 * `speckeeper session` as a function (CAP-01 to CAP-05): read and redact an
 * export, match it to commits, store it, show what would be sent, ask, check
 * the answer and write at most two things: a confirmation the user stated, and
 * citations. The CLI calls it and the workspace can, as it does `documentCode`.
 *
 * An export that cannot be read, and a session that matches no commit, end
 * before any run exists and leave nothing behind, not even a stored session.
 */
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { examplesFor, formatAddress, isBarePrefix, loadSpecSet } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import { UNKNOWN_REVISION, commitDiff, headCommit, openRepository, resolveCommit } from "../git/index.ts";
import { ModelError, openModel, sendInRun, sessionRequest, verifySessionResponse } from "../model/index.ts";
import type { KnownRule, Model, RejectedStatement } from "../model/index.ts";
import { DEFAULT_EXCLUDE } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { addressedRules } from "../review/index.ts";
import type { AddressedRule } from "../review/index.ts";
import { RunCancelledError, withRun } from "../runs/index.ts";
import type { OutboundPreview, Run, RunRecord, RunTrigger, RunUsage } from "../runs/index.ts";
import { MAX_EXPORT_BYTES, mergeSession, parseSessionExport, readSession, sessionPath, writeSession } from "../sessions/index.ts";
import type { Actor, SessionDiagnostic, SessionEvent } from "../sessions/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { OFFLINE_REASON, isCancel, mergeWrites } from "./document.ts";
import { DEFAULT_BUDGET_BYTES } from "./plan.ts";
import { matchSession, rulePaths, wroteQuote } from "./session-match.ts";
import type { SessionMatch } from "./session-match.ts";
import { decideSession } from "./session-outcomes.ts";
import type { ProposedRationale, SessionUse, UnusedStatement } from "./session-outcomes.ts";

export interface SessionOptions {
  /** Attach the session to this commit instead of looking for one. Any name Git resolves to a commit. */
  readonly commit?: string | undefined;
  /** Send without asking. */
  readonly yes?: boolean | undefined;
  /** Ask the model, show the diff and keep nothing: no spec, no evidence and no stored session. */
  readonly dryRun?: boolean | undefined;
  /** Send nothing (PRV-02). The session is matched and stored all the same: that is local. */
  readonly offline?: boolean | undefined;
  /** Write to spec files with uncommitted changes too (APP-04). */
  readonly allowDirty?: boolean | undefined;
  readonly model?: string | undefined;
  /** What one request may hold of the session, in bytes. Default `DEFAULT_BUDGET_BYTES`. */
  readonly budgetBytes?: number | undefined;
  /** The command line as typed, for the run record. */
  readonly args?: readonly string[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface SessionImport {
  readonly session: string;
  readonly format: string;
  /** Events of the session known after this import. */
  readonly events: number;
  readonly byActor: Readonly<Record<Actor, number>>;
  readonly added: number;
  /** Events of this export that were stored before, and lines that repeat one. */
  readonly known: number;
  readonly duplicates: number;
  readonly redactions: number;
  readonly ignoredFields: readonly string[];
  /** Where the redacted text is, relative to the project root; null when it was not stored. */
  readonly stored: string | null;
}

/** What a person is shown before anything is sent. The items are in the preview. */
export interface SessionPlan {
  readonly import: SessionImport;
  readonly match: SessionMatch;
  /** Rules asked about: those citing a file a matched commit changed. */
  readonly rules: readonly string[];
  /** Events that go to the model, by ID, and how many do not. Tool output never does. */
  readonly sent: readonly string[];
  readonly toolEventsLeftOut: number;
  readonly assistantEventsLeftOut: number;
}

export interface SessionApprovalRequest {
  readonly runId: string;
  readonly plan: SessionPlan;
  /** Every event that would go, with its size and redactions; the same as the run record's `preview`. */
  readonly preview: OutboundPreview;
  /** Aborted when the run is cancelled while the question is open. */
  readonly signal: AbortSignal;
}

export type SessionProgress =
  /** The run exists and holds the lock. */
  | { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] }
  | { readonly type: "step"; readonly step: string }
  | { readonly type: "plan"; readonly plan: SessionPlan; readonly preview: OutboundPreview };

export interface SessionHooks {
  /** As for `documentCode`: not called with `yes` or `offline`; without it, and without `yes`, nothing is sent. */
  readonly approve?: (request: SessionApprovalRequest) => Promise<boolean>;
  readonly progress?: (event: SessionProgress) => void;
}

/**
 * - `invalid-export`: `diagnostics` says which lines; nothing was kept and there is no run.
 * - `no-match`: no commit belongs to the session; nothing was kept and there is no run (CAP-02).
 * - `written`, `unchanged`: the session was read; `unchanged` means no file had to change.
 * - `dry-run`, `declined`, `offline`, `not-analyzed`, `failed`, `cancelled`: as for `documentCode`.
 */
export type SessionOutcome = "invalid-export" | "no-match" | "written" | "unchanged" | "dry-run" | "declined" | "offline" | "not-analyzed" | "failed" | "cancelled";

export interface SessionReport {
  readonly command: "session";
  readonly ok: boolean;
  readonly outcome: SessionOutcome;
  readonly reason: string | null;
  /** Null for `invalid-export` and `no-match`. */
  readonly runId: string | null;
  readonly revision: string;
  readonly provider: string;
  readonly model: string;
  /** Null when nothing was sent. A null cost is unknown, not zero. */
  readonly usage: RunUsage | null;
  readonly notices: readonly string[];
  readonly diagnostics: readonly SessionDiagnostic[];
  readonly import: SessionImport | null;
  readonly match: SessionMatch | null;
  readonly plan: SessionPlan | null;
  readonly preview: OutboundPreview | null;
  /** Observed rules now confirmed, or in a dry run would be. */
  readonly confirmed: readonly SessionUse[];
  /** Lines for a person to put under Rationale. Shown here only; evidence keeps the citation. */
  readonly rationale: readonly ProposedRationale[];
  /** Attached to open disputes. */
  readonly context: readonly SessionUse[];
  readonly cancelled: readonly UnusedStatement[];
  readonly ignored: readonly UnusedStatement[];
  /** Statements whose citation does not hold (CAP-04). */
  readonly rejected: readonly Pick<RejectedStatement, "kind" | "address" | "reason">[];
  /** Everything the run wrote, or in a dry run would, with its diff (REV-04). */
  readonly write: WriteSummary;
  readonly notAnalyzed: readonly { readonly what: string; readonly reason: string }[];
  readonly errors: readonly { readonly message: string; readonly subject: string | null }[];
}

const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
const size = (events: readonly SessionEvent[]): number => events.reduce((n, e) => n + Buffer.byteLength(e.text), 0);

/**
 * Imports the session export at `file`, a path as typed. Resolves with a
 * report whatever the outcome. Throws `LockHeldError` when another command is
 * writing, and an `Error` for a wrong option, an unreadable file, a folder
 * without Git or a name that is no commit, before any run exists.
 */
export async function importSession(project: Project, file: string, options: SessionOptions = {}, hooks: SessionHooks = {}): Promise<SessionReport> {
  const budget = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const dryRun = options.dryRun === true;
  const source = { projectRoot: project.projectRoot, specRoot: project.specRoot, exclude: project.configured ? project.exclude : DEFAULT_EXCLUDE };
  const model: Model = openModel(project, { model: options.model, offline: options.offline, env: options.env });
  const repository = await openRepository(project.projectRoot);
  if (repository === null) throw new Error("a session is evidence for commits, and this folder is not in a Git repository");
  const head = await headCommit(repository);
  if (head === UNKNOWN_REVISION) throw new Error("there is no commit yet that the session could belong to");
  const given = options.commit === undefined ? null : await resolveCommit(repository, options.commit);
  if (options.commit !== undefined && given === null) throw new Error(`--commit ${JSON.stringify(options.commit)} does not name a commit in this repository`);

  let bytes: Uint8Array;
  try {
    const at = resolve(file);
    const info = await stat(at);
    if (!info.isFile()) throw new Error("it is not a file");
    if (info.size > MAX_EXPORT_BYTES) throw new Error(`it is larger than ${MAX_EXPORT_BYTES / 1024 / 1024} MB`);
    bytes = await readFile(at);
  } catch (e) {
    throw new Error(`cannot read the session export ${file}: ${(e as NodeJS.ErrnoException).code === "ENOENT" ? "there is no such file" : (e as Error).message}`);
  }

  const none = { provider: model.provider, model: model.model, usage: null, notices: model.notices, plan: null, preview: null, confirmed: [], rationale: [], context: [], cancelled: [], ignored: [], rejected: [], notAnalyzed: [], errors: [] };
  const early = (outcome: "invalid-export" | "no-match", reason: string, more: Partial<SessionReport>): SessionReport => ({
    command: "session", ok: outcome === "no-match", outcome, reason, runId: null, revision: head, diagnostics: [], import: null, match: null, ...none, write: mergeWrites([], head, dryRun, []), ...more,
  });
  const parsed = parseSessionExport(bytes, file, model.redactor);
  if (!parsed.ok) return early("invalid-export", "the export was refused as a whole and nothing was imported", { diagnostics: parsed.diagnostics });
  const { session, format, duplicates, ignoredFields } = parsed.session;
  const merge = () => mergeSession(readSession(project, session), parsed.session, model.redactor);
  const first = merge();
  if (!first.ok) return early("invalid-export", `${first.conflicts.map((c) => c.message).join("; ")}. Evidence may cite what is stored, so it is not replaced. Delete ${sessionPath(session)} to start this session again`, {});

  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const rules = addressedRules(set, evidence);
  const { events } = first.session;
  const imported = (stored: string | null): SessionImport => ({
    session, format, duplicates, ignoredFields, stored,
    events: events.length,
    byActor: { user: events.filter((e) => e.actor === "user").length, assistant: events.filter((e) => e.actor === "assistant").length, tool: events.filter((e) => e.actor === "tool").length },
    added: first.added,
    known: first.known,
    redactions: events.reduce((n, e) => n + e.redactions, 0),
  });
  const result = await matchSession({ project: source, repository, head, events, rules, commit: given });
  if (result.match === null) return early("no-match", result.reason, { import: imported(null) });
  const { match } = result;

  let plan: SessionPlan | null = null;
  let stored: string | null = null;
  let offline = false;
  let failure: string | null = null;
  let summary: WriteSummary | null = null;
  let uses: Pick<SessionReport, "confirmed" | "rationale" | "context" | "cancelled" | "ignored"> = none;
  let rejected: SessionReport["rejected"] = [];
  let started: Run | undefined;
  const emit = (event: SessionProgress): void => hooks.progress?.(event);

  await withRun(project, { command: "session", args: options.args ?? [file], trigger: options.trigger, redact: model.redactor.text, now: options.now }, async (run) => {
    started = run;
    const stop = (): void => {
      if (!run.finished) run.cancel();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      if (options.signal?.aborted) stop();
      emit({ type: "started", runId: run.id, notices: model.notices });
      const step = (name: string): void => {
        run.step(name);
        emit({ type: "step", step: name });
      };
      // The match is the reason for all that follows, so the record keeps it (CAP-02).
      const about = `session ${session}, matched to ${match.commits.map((c) => `commit ${c.id.slice(0, 12)} (${c.basis.join("; ")})`).join(", ")}`;
      const end = (outcome: Parameters<Run["finish"]>[0], why: string | null = null): void => run.finish(outcome, why === null ? about : `${why}. ${about}`);

      run.throwIfCancelled();
      if (!dryRun) {
        step("Storing the session");
        const now = merge();
        if (!now.ok || JSON.stringify(now.session) !== JSON.stringify(first.session)) throw new Error("the stored session changed while this one was read; run the command again");
        writeSession(project, now.session);
        stored = sessionPath(session);
      }

      // Only rules the matched commits have to do with: a session alone says nothing (CAP-05, GIT-01).
      const files = new Set(match.commits.flatMap((c) => c.files));
      const asked = rules.filter((r) => !isBarePrefix(r.ruleId) && r.document.writable && !set.readOnlyPaths.has(r.document.path) && r.document.rules.filter((x) => x.id === r.ruleId).length === 1 && rulePaths(r).some((p) => files.has(p)));
      const known: KnownRule[] = asked.map((r) => ({ doc: r.documentId, id: r.ruleId, text: r.rule.text, examples: examplesFor(r.document, r.rule).map((e) => e.text) }));

      // What the user said goes whole, or not at all: a part left out could take a decision back. The assistant's words are context, newest first while they fit.
      const spoken = events.filter((e) => e.text.trim() !== "");
      const user = spoken.filter((e) => e.actor === "user");
      let room = budget - size(user);
      const kept = new Set(user.map((e) => e.event));
      const assistant = spoken.filter((e) => e.actor === "assistant");
      for (const e of [...assistant].reverse()) {
        const bytesOf = size([e]);
        if (bytesOf > room) continue;
        room -= bytesOf;
        kept.add(e.event);
      }
      const nothing =
        known.length === 0
          ? "no rule cites code the matched commit changed, so there is nothing a session could support"
          : user.length === 0
            ? "the user says nothing in this session, and nobody else's words count"
            : null;
      const tooLarge = size(user) > budget ? `what the user says in this session is ${size(user)} bytes, more than the ${budget} one request holds, and leaving some out could miss a change of mind` : null;
      const sending = nothing === null && tooLarge === null ? spoken.filter((e) => kept.has(e.event)) : [];
      const prepared = sending.length === 0 ? [] : [model.prepare(sessionRequest, { session, events: sending, rules: known })];
      plan = {
        import: imported(stored),
        match,
        rules: known.map((r) => formatAddress(r.doc, r.id)),
        sent: sending.map((e) => e.event),
        toolEventsLeftOut: events.filter((e) => e.actor === "tool").length,
        assistantEventsLeftOut: sending.length === 0 ? 0 : assistant.length - sending.filter((e) => e.actor === "assistant").length,
      };
      if (plan.assistantEventsLeftOut > 0) run.notAnalyzed(`session ${session}`, `${count(plan.assistantEventsLeftOut, "assistant event")} left out to keep the request within ${budget} bytes; everything the user said is in it`);
      const documents = [...new Map(asked.map((r) => [r.document.path, r.documentId]))];
      run.documents(...documents.map(([path, id]) => ({ path, id, state: "pending" as const })));

      // The outbound preview and its approval (PRV-02). What is shown is what is sent.
      let preview = model.preview(prepared);
      const settle = (approval: OutboundPreview["approval"]): void => {
        preview = { ...preview, approval };
        run.preview(preview);
      };
      if (prepared.length === 0) {
        settle("not-required");
        emit({ type: "plan", plan, preview });
        run.documents(...documents.map(([path]) => ({ path, state: tooLarge === null ? ("unchanged" as const) : ("not-analyzed" as const) })));
        if (tooLarge === null) return end("succeeded", nothing);
        run.notAnalyzed(`session ${session}`, tooLarge);
        return end("not-analyzed", tooLarge);
      }
      run.preview(preview);
      emit({ type: "plan", plan, preview });
      if (options.offline) {
        offline = true;
        settle("declined");
        return end("declined", OFFLINE_REASON);
      }
      if (options.yes) settle("not-required");
      else {
        step("Waiting for approval to send the session");
        run.throwIfCancelled();
        const cancelled = new Promise<never>((_, reject) => run.signal.addEventListener("abort", () => reject(new RunCancelledError()), { once: true }));
        cancelled.catch(() => {});
        const agreed = hooks.approve ? await Promise.race([hooks.approve({ runId: run.id, plan, preview, signal: run.signal }), cancelled]) : false;
        settle(agreed ? "approved" : "declined");
        if (!agreed) return end("declined", "what would be sent was not approved");
      }

      step("Reading the session");
      let answer;
      try {
        answer = await sendInRun(run, model, prepared[0]!);
      } catch (e) {
        if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
        failure = e.message;
        // An unusable answer may be quoted in the message, and it may quote the session (PRV-04).
        const why = e.kind === "invalid-output" ? "the model gave no answer of the required form" : e.message;
        run.notAnalyzed(`session ${session}`, why);
        return end("not-analyzed", why);
      }

      // The model proposed. From here on fixed rules decide (CAP-03 to CAP-05).
      const verified = verifySessionResponse(answer.response, sending, known);
      rejected = verified.rejected.map(({ kind, address, reason }) => ({ kind, address, reason }));
      run.rejectEvidence(rejected.map((r) => ({ rule: r.address ?? `session ${session}`, reason: `${r.kind}: ${r.reason}` })));
      const wrote = new Set<string>();
      const wanted = new Set(verified.statements.filter((s) => s.kind === "reason").map((s) => s.address!));
      for (const rule of asked) {
        const address = formatAddress(rule.documentId, rule.ruleId);
        if (wanted.has(address) && (await commitsWrote(rule))) wrote.add(address);
      }
      const decisions = decideSession(verified.statements, verified.rejected, asked, { session, time: (options.now?.() ?? new Date()).toISOString(), changedByCommit: (a) => wrote.has(a) });
      uses = decisions;
      if (decisions.changes.length > 0) {
        const writeOptions = { allowDirty: options.allowDirty === true };
        run.throwIfCancelled();
        const done = dryRun ? await run.wouldApply({ documents: decisions.changes }, writeOptions) : await run.apply({ documents: decisions.changes }, writeOptions);
        summary = done;
        // A use that was not written is not one.
        const skippedFiles = new Map(done.filesSkipped.map((f) => [f.path, f.message]));
        const skippedRules = new Map(done.rules.skipped.map((s) => [formatAddress(s.documentId, s.ruleId), s.message]));
        const pathOf = new Map(asked.map((r) => [formatAddress(r.documentId, r.ruleId), r.document.path]));
        const why = (address: string): string | undefined => skippedFiles.get(pathOf.get(address)!) ?? skippedRules.get(address);
        const held = [...decisions.confirmed.map((u) => ({ ...u, kind: "decision" as const })), ...decisions.context.map((u) => ({ ...u, kind: "conflict" as const }))].flatMap((u) => {
          const reason = why(u.address);
          return reason === undefined ? [] : [{ ...u, reason }];
        });
        uses = {
          confirmed: decisions.confirmed.filter((u) => why(u.address) === undefined),
          context: decisions.context.filter((u) => why(u.address) === undefined),
          rationale: decisions.rationale,
          cancelled: decisions.cancelled,
          ignored: [...decisions.ignored, ...held],
        };
        // Nothing else will come back for this file, so a skip is a failure here.
        for (const f of done.filesSkipped) if (dryRun || f.reason === "uncommitted-changes") run.error(f.message, f.path);
      }
      const touched = new Set(run.record.documents.filter((d) => d.state === "written" || d.state === "skipped").map((d) => d.path));
      run.documents(...documents.filter(([path]) => !touched.has(path)).map(([path]) => ({ path, state: "unchanged" as const })));
      end(run.record.errors.length > 0 ? "failed" : "succeeded", dryRun ? "dry run: nothing was written" : null);
    } catch (e) {
      if (!isCancel(run, e)) throw e;
      if (!run.finished) run.finish("cancelled", "stopped on request");
    } finally {
      options.signal?.removeEventListener("abort", stop);
    }
  });

  /** Whether a matched commit wrote a line the rule cites (CAP-03). */
  async function commitsWrote(rule: AddressedRule): Promise<boolean> {
    const cited = [...(rule.entry?.sources ?? []), ...(rule.entry?.dispute?.sources ?? [])];
    for (const c of match.commits) {
      for (const s of cited) if (s.quote !== undefined && c.files.includes(s.path) && wroteQuote(await commitDiff(repository!, c.id, s.path), s.quote)) return true;
    }
    return false;
  }

  const final: RunRecord = started!.record;
  const write = mergeWrites(summary === null ? [] : [summary], final.revision, dryRun, final.write.evidenceRejected);
  const outcome: SessionOutcome =
    final.outcome === "succeeded" ? (dryRun ? "dry-run" : write.filesWritten.length > 0 ? "written" : "unchanged") : final.outcome === "declined" ? (offline ? "offline" : "declined") : final.outcome === "cancelled" || final.outcome === "not-analyzed" ? final.outcome : "failed";
  return {
    command: "session",
    ok: outcome === "written" || outcome === "unchanged" || outcome === "dry-run" || outcome === "offline",
    outcome,
    reason: failure ?? final.outcomeReason,
    runId: final.id,
    revision: final.revision,
    provider: final.provider ?? model.provider,
    model: final.model ?? model.model,
    usage: final.usage,
    notices: model.notices,
    diagnostics: [],
    import: imported(stored),
    match,
    plan,
    preview: final.preview,
    ...{ confirmed: uses.confirmed, rationale: uses.rationale, context: uses.context, cancelled: uses.cancelled, ignored: uses.ignored },
    rejected,
    write,
    notAnalyzed: final.notAnalyzed,
    errors: final.errors,
  };
}
