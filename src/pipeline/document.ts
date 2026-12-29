/**
 * `speckeeper document` as a function (NEW-02 to NEW-06): survey, plan, the
 * outbound preview and its approval, then per document one request, the
 * evidence check, matching against what is there and one write. The CLI and
 * the workspace both call it; neither does any of this itself.
 *
 * It all happens inside one run record, so whoever watches the record sees the
 * step, each document's state and the preview waiting for an answer, and can
 * stop it between documents with `requestCancel` (UI-06, UI-08).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { activeRules, examplesFor, loadSpecSet } from "../documents/index.ts";
import type { SpecDocument, SpecSet } from "../documents/index.ts";
import { loadEvidence, readInside } from "../evidence/index.ts";
import type { EvidenceFile, EvidenceMap } from "../evidence/index.ts";
import { UNKNOWN_REVISION, fileStates, openRepository, readBlobs } from "../git/index.ts";
import {
  DEFAULT_MAX_RULES,
  ModelError,
  blockedPaths,
  documentRequest,
  explainUnreadable,
  limitRules,
  openModel,
  readSources,
  sendInRun,
  verifyDocumentResponse,
} from "../model/index.ts";
import type { DocumentResponse, DroppedTest, KnownRule, Model, OutboundItem, PreparedRequest, SourceMap, VerifiedRule } from "../model/index.ts";
import { DEFAULT_EXCLUDE } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { loadReview } from "../review/index.ts";
import type { ConfirmCandidate } from "../review/index.ts";
import { RunCancelledError, withRun } from "../runs/index.ts";
import type { OutboundPreview, Run, RunDocument, RunRecord, RunTrigger, RunUsage } from "../runs/index.ts";
import { PathRejectedError, checkWritePath } from "../write/index.ts";
import type { ChangeStep, DocumentChange, EvidenceDraft, EvidenceRejection, WriteSummary } from "../write/index.ts";
import { sortProposals } from "./match.ts";
import type { MatchedProposal, SuppressedProposal } from "./match.ts";
import { DEFAULT_BUDGET_BYTES, planDocuments, selectFiles } from "./plan.ts";
import type { PlannedDocument } from "./plan.ts";
import { surveyFiles } from "./survey.ts";
import type { Survey } from "./survey.ts";

export interface DocumentOptions {
  /** What to document, relative to the project root. Empty for the whole project. */
  readonly paths?: readonly string[];
  /** Send and, without Git, write without asking. */
  readonly yes?: boolean | undefined;
  /** Ask the model, show the diff and write nothing to the specs or the evidence. */
  readonly dryRun?: boolean | undefined;
  /** Send nothing (PRV-02): the run ends after the plan and the preview. */
  readonly offline?: boolean | undefined;
  /** Write to spec files with uncommitted changes too (APP-04). */
  readonly allowDirty?: boolean | undefined;
  /** Instead of the model in project.toml. */
  readonly model?: string | undefined;
  /** Rules added per document in this run. Default 12 (NEW-03). */
  readonly maxRules?: number | undefined;
  /** What one request may hold of the project, in bytes. Default `DEFAULT_BUDGET_BYTES`. */
  readonly budgetBytes?: number | undefined;
  /** The command line as typed, for the run record. */
  readonly args?: readonly string[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  /** Abort it to stop the run, as Ctrl-C does. `requestCancel` with the run's ID does the same from anywhere. */
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
}

/** What a person is shown before anything is sent (NEW-02). */
export interface DocumentPlan {
  /** The commit analyzed, or "unknown". */
  readonly revision: string;
  /** False in a folder without Git. */
  readonly tracked: boolean;
  readonly roots: readonly string[];
  /** Files left out before reading. */
  readonly leftOut: Survey["leftOut"];
  readonly documents: readonly {
    readonly key: string;
    readonly existing: PlannedDocument["existing"];
    readonly paths: readonly string[];
    /** The files that go to the model, in the order sent. */
    readonly files: readonly string[];
    /** Files of this document that do not go, each reported as not analyzed. */
    readonly filesLeftOut: number;
    /** Rules the document has, told to the model so that it reports only what is new. */
    readonly knownRules: number;
    /** Why nothing is sent for it; null when something is. */
    readonly skipped: string | null;
    /** True when the spec file has uncommitted changes, so new rules for it are skipped without `allowDirty`. */
    readonly uncommitted: boolean;
  }[];
}

export interface ApprovalRequest {
  readonly runId: string;
  readonly plan: DocumentPlan;
  /** Every file that would go and the estimate; the same as the run record's `preview`. */
  readonly preview: OutboundPreview;
  /** Aborted when the run is cancelled while the question is open. */
  readonly signal: AbortSignal;
}

export type DocumentEvent =
  /** The run exists and holds the lock. */
  | { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] }
  | { readonly type: "step"; readonly step: string }
  | { readonly type: "plan"; readonly plan: DocumentPlan; readonly preview: OutboundPreview }
  /** A document was taken up (`running`) or dealt with (any other state). */
  | { readonly type: "document"; readonly index: number; readonly total: number; readonly document: DocumentResult };

export interface DocumentHooks {
  /**
   * Decides whether the previewed files may be sent. Not called with `yes` or
   * `offline`. Without it, and without `yes`, nothing is sent. It may take as
   * long as a person needs: the run waits, with the preview recorded as pending.
   */
  readonly approve?: (request: ApprovalRequest) => Promise<boolean>;
  /** Without Git: asked with the diff before each write, unless `yes` (APP-04). */
  readonly confirmWrite?: (diff: string) => Promise<boolean>;
  readonly progress?: (event: DocumentEvent) => void;
}

/** What became of one planned document. */
export interface DocumentResult {
  readonly key: string;
  /** Null for a new document until the model has named it. */
  readonly id: string | null;
  readonly path: string | null;
  /** True when this run created the file, or in a dry run would have. */
  readonly created: boolean;
  readonly state: RunDocument["state"];
  readonly message: string | null;
  /** Files sent for it. */
  readonly files: number;
  /** Addresses of the rules added. */
  readonly added: readonly string[];
  /** Proposals the document already had; nothing was changed for them. */
  readonly matched: readonly MatchedProposal[];
  /** Proposals held back because a person rejected them (DOC-11). */
  readonly suppressed: readonly SuppressedProposal[];
  /** Proposals dropped because their evidence does not exist (NEW-04). */
  readonly rejected: readonly EvidenceRejection[];
  /** Test references dropped from rules that were kept. */
  readonly droppedTests: readonly DroppedTest[];
  /** Verified new rules beyond the limit for one run; they were not written. */
  readonly overLimit: readonly { readonly prefix: string; readonly text: string }[];
}

/**
 * - `written`, `unchanged`: the run did its work; `unchanged` means there was nothing new.
 * - `dry-run`: `write.diff` is what would be written.
 * - `declined`: sending, or without Git the write, was not approved.
 * - `offline`: `--offline` was given, so the run stopped before the first request.
 * - `not-analyzed`: the model could not be asked or gave no usable answer for some document.
 * - `failed`: something else went wrong; `errors` says what.
 * - `cancelled`: stopped on request. What was written before stays.
 */
export type DocumentOutcome = "written" | "unchanged" | "dry-run" | "declined" | "offline" | "not-analyzed" | "failed" | "cancelled";

export interface DocumentReport {
  readonly command: "document";
  readonly ok: boolean;
  readonly outcome: DocumentOutcome;
  readonly reason: string | null;
  readonly runId: string;
  readonly revision: string;
  readonly provider: string;
  readonly model: string;
  /** Null when nothing was sent. A null cost is unknown, not zero. */
  readonly usage: RunUsage | null;
  readonly notices: readonly string[];
  readonly plan: DocumentPlan | null;
  readonly preview: OutboundPreview | null;
  readonly documents: readonly DocumentResult[];
  /** Everything the run wrote, or in a dry run would, with its diff (REV-04). */
  readonly write: WriteSummary;
  readonly notAnalyzed: readonly { readonly what: string; readonly reason: string }[];
  readonly errors: readonly { readonly message: string; readonly subject: string | null }[];
  /** At most ten, in the order `status` lists them, for the documents of this run (NEW-06). Empty for a dry run. */
  readonly worthConfirming: readonly ConfirmCandidate[];
}

export const OFFLINE_REASON = "--offline was given, so nothing was sent to a model and nothing was analyzed";

interface Prepared {
  readonly planned: PlannedDocument;
  readonly sent: readonly OutboundItem[];
  readonly request: PreparedRequest<DocumentResponse>;
}

export const isCancel = (run: Run, e: unknown): boolean => e instanceof RunCancelledError || (run.signal.aborted && e instanceof Error && e.name === "AbortError");

/** Files as they are in the analyzed commit, unredacted, for digests only: none of this is sent. */
export async function readRaw(project: { readonly projectRoot: string; readonly exclude: readonly string[] }, revision: string, paths: readonly string[]): Promise<Map<string, string>> {
  const blocked = await blockedPaths(project, paths);
  const allowed = paths.filter((p) => !blocked.has(p));
  const repository = revision === UNKNOWN_REVISION ? null : await openRepository(project.projectRoot);
  const blobs = repository ? await readBlobs(repository, allowed.map((path) => ({ commit: revision, path }))) : await Promise.all(allowed.map((p) => readInside(project.projectRoot, p)));
  return new Map(allowed.flatMap((path, i): [string, string][] => (blobs[i] ? [[path, blobs[i].toString("utf8")]] : [])));
}

/**
 * Why the model's choice for a new document cannot be used; null when it can.
 * The rule: the path is a Markdown file under the spec root that the write
 * path would accept (APP-01) and that does not exist, and the ID is free.
 * `paths` is never the model's to choose: the plan's globs are written.
 */
function newTargetProblem(project: Project, set: SpecSet, taken: { readonly ids: Set<string>; readonly paths: Set<string> }, id: string, path: string): string | null {
  if (!path.startsWith(`${project.specRoot}/`)) return `the model named ${JSON.stringify(path)} as the document, which is not under ${project.specRoot}/; nothing was written`;
  try {
    checkWritePath(project, path, "spec");
  } catch (e) {
    if (!(e instanceof PathRejectedError)) throw e;
    return `${e.message}; nothing was written`;
  }
  if (taken.paths.has(path) || set.documents.some((d) => d.path === path) || existsSync(join(project.projectRoot, path))) {
    return `the model named ${path} as the document, which exists and covers other code; nothing was written`;
  }
  if (taken.ids.has(id) || set.byId.has(id)) return `the model chose the ID ${id}, which another document has; nothing was written`;
  return null;
}

export const emptySummary = (revision: string): WriteSummary => ({
  outcome: "unchanged",
  revision,
  filesWritten: [],
  filesSkipped: [],
  rules: { added: [], rewritten: [], retired: [], removed: [], superseded: [], confirmed: [], disputed: [], observed: [], allocated: [], skipped: [] },
  evidenceRejected: [],
  evidenceRepaired: [],
  diff: "",
});

/** Several writes as one summary. What a declined write lists was not written, and is left out. */
export function mergeWrites(parts: readonly WriteSummary[], revision: string, dryRun: boolean, evidenceRejected: readonly EvidenceRejection[]): WriteSummary {
  const total = emptySummary(revision);
  const done = parts.filter((p) => p.outcome !== "declined");
  const each = <T>(pick: (s: WriteSummary) => readonly T[], from: readonly WriteSummary[] = done): T[] => from.flatMap(pick);
  const filesWritten = each((s) => s.filesWritten);
  const declined = parts.some((p) => p.outcome === "declined");
  return {
    ...total,
    outcome: filesWritten.length > 0 ? (dryRun ? "dry-run" : "written") : declined ? "declined" : "unchanged",
    filesWritten,
    filesSkipped: each((s) => s.filesSkipped, parts),
    rules: {
      added: each((s) => s.rules.added),
      rewritten: each((s) => s.rules.rewritten),
      retired: each((s) => s.rules.retired),
      removed: each((s) => s.rules.removed),
      superseded: each((s) => s.rules.superseded),
      confirmed: each((s) => s.rules.confirmed),
      disputed: each((s) => s.rules.disputed),
      observed: each((s) => s.rules.observed),
      allocated: each((s) => s.rules.allocated),
      skipped: each((s) => s.rules.skipped, parts),
    },
    evidenceRejected,
    evidenceRepaired: each((s) => s.evidenceRepaired),
    diff: done.map((s) => s.diff).join(""),
  };
}

/**
 * Documents code: writes observed rules with evidence for the files under
 * `options.paths`, as one recorded run. Resolves with a report whatever the
 * outcome, cancellation included. Throws `LockHeldError` when another command
 * is writing, and an `Error` for a wrong option, before any run exists; throws
 * what went wrong unexpectedly, after recording the run as failed.
 */
export async function documentCode(project: Project, options: DocumentOptions = {}, hooks: DocumentHooks = {}): Promise<DocumentReport> {
  const maxRules = options.maxRules ?? DEFAULT_MAX_RULES;
  if (!Number.isSafeInteger(maxRules) || maxRules < 1) throw new Error("the rule limit must be a whole number from 1");
  const budget = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  // Without project.toml the exclusions `init` would write apply (PRV-01).
  const source = { projectRoot: project.projectRoot, specRoot: project.specRoot, exclude: project.configured ? project.exclude : DEFAULT_EXCLUDE };
  const model: Model = openModel(project, { model: options.model, offline: options.offline, env: options.env });
  const dryRun = options.dryRun === true;
  const emit = (event: DocumentEvent): void => hooks.progress?.(event);

  let plan: DocumentPlan | null = null;
  let offline = false;
  let reason: string | null = null;
  const results: DocumentResult[] = [];
  const writes: WriteSummary[] = [];
  let started: Run | undefined;

  await withRun(project, { command: "document", args: options.args ?? options.paths ?? [], trigger: options.trigger, redact: model.redactor.text, now: options.now }, async (run) => {
    started = run;
    const stop = (): void => {
      if (!run.finished) run.cancel();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      if (options.signal?.aborted) stop();
      emit({ type: "started", runId: run.id, notices: model.notices });
      const step = (name: string, more: Parameters<Run["step"]>[1] = {}): void => {
        run.step(name, more);
        emit({ type: "step", step: name });
      };
      const end = (outcome: Parameters<Run["finish"]>[0], why: string | null = null): void => {
        reason = why;
        run.finish(outcome, why);
      };
      const revision = run.record.revision;

      // Survey and plan (NEW-02). Nothing is opened before the exclusions have had their say (PRV-01).
      step("Surveying files");
      const survey = await surveyFiles(source, options.paths ?? []);
      const everything = survey.roots.join(", ");
      if (survey.files.length === 0) {
        run.error(`there are no ${survey.tracked ? "tracked " : ""}files to document under ${everything}${survey.tracked ? "; a new file counts once it is added to Git" : ""}`);
        return;
      }
      run.notAnalyzedAll(survey.empty.map((root) => ({ what: root, reason: `no ${survey.tracked ? "tracked " : ""}files are there` })));
      const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
      const planned = planDocuments(set, survey.files, survey.roots);

      step("Reading files", { total: survey.files.length });
      const sources = await readSources(source, revision, survey.files, model.redactor);
      const repository = await openRepository(project.projectRoot);
      const dirty = repository ? await fileStates(repository, planned.flatMap((p) => (p.existing ? [p.existing.path] : []))) : new Map<string, string>();
      const prepared: Prepared[] = [];
      const unread: { what: string; reason: string }[] = [];
      const planDocumentsShown: DocumentPlan["documents"][number][] = [];
      for (const p of planned) {
        const readable: OutboundItem[] = [];
        for (const path of p.files) {
          const file = sources.get(path)!;
          if (file.ok) readable.push(file.item);
          else unread.push({ what: path, reason: explainUnreadable(file.reason) });
        }
        const { sent, leftOut } = selectFiles(readable, budget);
        unread.push(...leftOut.map((f) => ({ what: f.path, reason: `left out to keep the request for ${p.key} within ${budget} bytes of source; tests and exported interfaces went first` })));
        const document = p.existing ? set.documents.find((d) => d.path === p.existing!.path)! : null;
        const known: KnownRule[] = document ? activeRules(document).flatMap((r) => (r.id === null ? [] : [{ doc: document.id!, id: r.id, text: r.text, examples: examplesFor(document, r).map((e) => e.text) }])) : [];
        const skipped = p.blocked ?? (sent.length === 0 ? "none of its files can be sent" : null);
        if (skipped === null) {
          const target = p.existing ? { id: p.existing.id, path: p.existing.path, title: p.existing.title, paths: p.paths } : { paths: p.paths };
          prepared.push({ planned: p, sent, request: model.prepare(documentRequest, { target, specRoot: project.specRoot, files: sent, existing: known, maxRules }) });
        } else if (p.blocked !== null) unread.push(...sent.map((f) => ({ what: f.path, reason: `${p.key}: ${p.blocked}` })));
        planDocumentsShown.push({
          key: p.key,
          existing: p.existing,
          paths: p.paths,
          files: skipped === null ? sent.map((f) => f.path) : [],
          filesLeftOut: p.files.length - (skipped === null ? sent.length : 0),
          knownRules: known.length,
          skipped,
          uncommitted: p.existing !== null && (dirty.get(p.existing.path) ?? "clean") !== "clean",
        });
      }
      run.notAnalyzedAll(unread);
      plan = { revision, tracked: survey.tracked, roots: survey.roots, leftOut: survey.leftOut, documents: planDocumentsShown };
      for (const d of planDocumentsShown) {
        const base: DocumentResult = { key: d.key, id: d.existing?.id ?? null, path: d.existing?.path ?? null, created: false, state: d.skipped === null ? "pending" : "skipped", message: d.skipped, files: d.files.length, added: [], matched: [], suppressed: [], rejected: [], droppedTests: [], overLimit: [] };
        results.push(base);
      }
      const count = (n: number): string => `${n} ${n === 1 ? "file" : "files"}`;
      run.documents(...planDocumentsShown.map((d) => ({ path: d.key, id: d.existing?.id ?? null, state: d.skipped === null ? ("pending" as const) : ("skipped" as const), message: d.skipped ?? `${d.existing ? "" : "new document, "}${count(d.files.length)}` })));
      const update = (key: string, change: Partial<DocumentResult>): DocumentResult => {
        const at = results.findIndex((r) => r.key === key);
        return (results[at] = { ...results[at]!, ...change });
      };

      // The outbound preview and its approval (PRV-02, UI-08). Requests are prepared first: what is shown is what is sent.
      let preview = model.preview(prepared.map((p) => p.request));
      run.preview(preview);
      emit({ type: "plan", plan, preview });
      if (prepared.length === 0) {
        run.error(`nothing under ${everything} can be sent to a model`);
        return;
      }
      const settle = (approval: OutboundPreview["approval"]): void => {
        preview = { ...preview, approval };
        run.preview(preview);
      };
      if (options.offline) {
        offline = true;
        settle("declined");
        return end("declined", OFFLINE_REASON);
      }
      if (!dryRun && !survey.tracked && !options.yes && !hooks.confirmWrite) {
        settle("declined");
        return end("declined", "this folder is not in a Git repository, so a write cannot be undone, and nobody can be asked to confirm one");
      }
      if (options.yes) settle("not-required");
      else {
        step("Waiting for approval to send files");
        run.throwIfCancelled();
        const cancelled = new Promise<never>((_, reject) => run.signal.addEventListener("abort", () => reject(new RunCancelledError()), { once: true }));
        cancelled.catch(() => {});
        const agreed = hooks.approve ? await Promise.race([hooks.approve({ runId: run.id, plan, preview, signal: run.signal }), cancelled]) : false;
        settle(agreed ? "approved" : "declined");
        if (!agreed) return end("declined", "what would be sent was not approved");
      }

      // One request, one check and one write per document, so that stopping between two leaves whole documents (UI-06).
      const taken = { ids: new Set<string>(), paths: new Set<string>() };
      let unanswered = 0;
      for (const [index, { planned: p, sent, request }] of prepared.entries()) {
        run.throwIfCancelled();
        const total = prepared.length;
        step("Documenting", { detail: p.existing?.id ?? p.key, done: index, total });
        run.documents({ path: p.key, state: "running" });
        emit({ type: "document", index, total, document: update(p.key, { state: "running" }) });
        const settled = (path: string, state: RunDocument["state"], message: string | null, more: Partial<DocumentResult> = {}): void => {
          run.documents({ path, state, message });
          emit({ type: "document", index, total, document: update(p.key, { state, message, ...more }) });
        };

        let answer;
        try {
          answer = await sendInRun(run, model, request);
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          run.notAnalyzed(p.key, e.message);
          settled(p.key, "not-analyzed", e.message);
          unanswered += 1;
          // A provider that is not there will not be there for the next document either.
          if (e.kind === "unavailable" || e.kind === "offline") {
            for (const rest of prepared.slice(index + 1)) update(rest.planned.key, { state: "not-analyzed", message: "the model could not be asked" });
            unanswered += total - index - 1;
            break;
          }
          continue;
        }

        const [proposed, ...extra] = answer.response.documents;
        if (extra.length > 0) run.notAnalyzed(p.key, `the model answered with ${extra.length + 1} documents where one was asked for; only the first was used`);
        if (!proposed) {
          settled(p.key, "unchanged", "the model found no behavior to record");
          continue;
        }
        const id = p.existing?.id ?? proposed.id;
        const path = p.existing?.path ?? proposed.path;
        if (!p.existing) {
          const problem = newTargetProblem(project, set, taken, id, path);
          if (problem !== null) {
            run.error(problem, p.key);
            settled(p.key, "failed", problem);
            continue;
          }
          taken.ids.add(id);
          taken.paths.add(path);
          run.renameDocument(p.key, path);
          run.documents({ path, id });
          update(p.key, { id, path });
        }

        // Evidence is checked against exactly what was sent (NEW-04): a citation of anything else is not one.
        const cited: SourceMap = new Map(sent.map((item) => [item.path, { ok: true, item }]));
        const verified = verifyDocumentResponse({ documents: [{ ...proposed, id }] }, cited);
        const rejected = verified.rejected.map(({ rule, reason: why }) => ({ rule, reason: why }));
        run.rejectEvidence(rejected);

        const document: SpecDocument | null = p.existing ? set.documents.find((d) => d.path === path)! : null;
        const file = evidenceOf(evidence, id);
        const rejectedPaths = [...new Set((file?.rejected ?? []).flatMap((r) => r.sources.map((s) => s.path)))];
        const raw = rejectedPaths.length > 0 ? await readRaw(source, revision, rejectedPaths) : new Map<string, string>();
        const sorted = sortProposals(verified.documents[0]!.rules, document, file, (at) => raw.get(at) ?? null);
        const { kept, over } = limitRules(sorted.fresh, maxRules);
        if (over.length > 0) run.notAnalyzed(p.key, `${over.length} more new ${over.length === 1 ? "rule was" : "rules were"} proposed than the ${maxRules} one run adds to a document; run document again for the rest`);
        // Only of rules that are written: a test dropped from a rule that is not, is of no interest.
        const names = new Set(kept.map((r) => `${id} [${r.prefix}] ${r.text}`));
        const found = { matched: sorted.matched, suppressed: sorted.suppressed, rejected, droppedTests: verified.droppedTests.filter((t) => names.has(t.rule)), overLimit: over.map(({ prefix, text }) => ({ prefix, text })) };
        if (kept.length === 0) {
          settled(path, "unchanged", p.existing ? null : "no rule could be recorded, so the document was not created", found);
          continue;
        }

        const time = (options.now?.() ?? new Date()).toISOString();
        const steps = kept.map((rule): ChangeStep => ({
          operation: { op: "add", prefix: rule.prefix, label: "observed", text: rule.text, example: rule.example },
          evidence: evidenceFor(rule, revision, time, answer.model),
        }));
        const change: DocumentChange = {
          path,
          ...(p.existing ? {} : { create: { id, kind: proposed.kind, title: proposed.title, paths: [...p.paths], intent: proposed.intent } }),
          steps,
        };
        const summary = dryRun
          ? await run.wouldApply({ documents: [change] }, { allowDirty: options.allowDirty === true })
          : await run.apply({ documents: [change] }, { yes: options.yes === true, allowDirty: options.allowDirty === true, ...(hooks.confirmWrite ? { confirm: hooks.confirmWrite } : {}) });
        writes.push(summary);
        const skipped = summary.filesSkipped.find((f) => f.path === path);
        const more = { ...found, added: summary.outcome === "declined" ? [] : summary.rules.added, created: !p.existing && !skipped && summary.outcome !== "declined" };
        if (skipped) {
          const failed = skipped.reason !== "uncommitted-changes";
          if (failed && dryRun) run.error(skipped.message, path);
          settled(path, failed ? "failed" : "skipped", skipped.message, more);
        } else if (summary.outcome === "declined") settled(path, "skipped", "the change was not confirmed", more);
        else if (dryRun) settled(path, "unchanged", `dry run: ${summary.rules.added.length} ${summary.rules.added.length === 1 ? "rule" : "rules"} would be added`, more);
        else settled(path, "written", null, more);
      }

      run.step("Finished", { done: prepared.length, total: prepared.length });
      if (unanswered > 0) end("not-analyzed", `the model gave no usable answer for ${unanswered} of ${prepared.length} ${prepared.length === 1 ? "document" : "documents"}`);
      else if (dryRun && run.record.errors.length === 0) end("succeeded", "dry run: nothing was written");
    } catch (e) {
      if (!isCancel(run, e)) throw e;
      results.forEach((r, i) => {
        if (r.state === "pending" || r.state === "running") results[i] = { ...r, state: "cancelled" };
      });
      reason = "stopped on request";
      if (!run.finished) run.finish("cancelled", reason);
    } finally {
      options.signal?.removeEventListener("abort", stop);
    }
  });

  const final: RunRecord = started!.record;
  const write = mergeWrites(writes, final.revision, dryRun, final.write.evidenceRejected);
  const outcome: DocumentOutcome =
    final.outcome === "succeeded"
      ? dryRun
        ? "dry-run"
        : write.filesWritten.length > 0
          ? "written"
          : "unchanged"
      : final.outcome === "declined"
        ? offline
          ? "offline"
          : "declined"
        : final.outcome === "cancelled" || final.outcome === "not-analyzed"
          ? final.outcome
          : "failed";
  // Documents the run never got to read as the record has them.
  const documents = results.map((r) => (r.state === "pending" || r.state === "running" ? { ...r, state: final.documents.find((d) => d.path === (r.path ?? r.key))?.state ?? r.state } : r));
  return {
    command: "document",
    ok: outcome === "written" || outcome === "unchanged" || outcome === "dry-run" || outcome === "offline",
    outcome,
    reason: final.outcomeReason ?? reason,
    runId: final.id,
    revision: final.revision,
    provider: final.provider ?? model.provider,
    model: final.model ?? model.model,
    usage: final.usage,
    notices: model.notices,
    plan,
    preview: final.preview,
    documents,
    write,
    notAnalyzed: final.notAnalyzed,
    errors: final.errors,
    worthConfirming: dryRun ? [] : await worthConfirming(project, documents),
  };
}

export function evidenceOf(evidence: EvidenceMap, id: string): EvidenceFile | null {
  const parsed = evidence.get(id);
  return parsed?.ok ? parsed.file : null;
}

/** What the evidence file records for a rule this run adds (DOC-07). The write path adds the digest of the text. */
function evidenceFor(rule: VerifiedRule, commit: string, time: string, model: string): EvidenceDraft {
  return {
    origin: "document",
    commit,
    time,
    model,
    sources: rule.sources,
    tests: rule.tests,
    ...(rule.confirm_hint === null ? {} : { confirm_hint: rule.confirm_hint }),
  };
}

/** The part of `status`'s list that is about this run's documents, in its order (NEW-06). */
async function worthConfirming(project: Project, documents: readonly DocumentResult[]): Promise<ConfirmCandidate[]> {
  const ids = new Set(documents.flatMap((d) => (d.id === null ? [] : [d.id])));
  if (ids.size === 0) return [];
  try {
    return (await loadReview(project)).worthConfirming.filter((c) => ids.has(c.documentId));
  } catch {
    // The run is done and recorded; `status` will say what is wrong with the specs.
    return [];
  }
}
