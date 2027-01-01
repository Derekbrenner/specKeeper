/**
 * `speckeeper sync` as a function (GIT-01 to GIT-05, GIT-07 to GIT-09): the
 * checked-out branch from its last synced commit to HEAD, committed trees
 * only. The net diff decides; the model reports what it did to each rule and
 * `decideOutcomes` chooses rewrite, retire, add or dispute. The CLI and the
 * workspace both call it; neither does any of this itself.
 *
 * Like `documentCode` it all happens inside one run record: the commit range,
 * the step, each document's state and the preview waiting for an answer are
 * there for whoever watches, and `requestCancel` stops it between documents.
 *
 * The checkpoint (`.speckeeper/local/sync.json`, one commit per branch) moves
 * to HEAD only when every document that had to be asked was answered and
 * every write succeeded. See `SyncReport.checkpoint`.
 */
import { pointerInForce } from "../context/index.ts";
import { activeRules, examplesFor, formatAddress, isBarePrefix, loadSpecSet, parseAddress, resolveAddress } from "../documents/index.ts";
import type { SpecDocument } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import type { SourceReference } from "../evidence/index.ts";
import {
  changedFiles,
  commitFiles,
  countCommits,
  currentBranch,
  fileDiff,
  fileStates,
  headCommit,
  lastCommitTouching,
  openRepository,
  rangeCommits,
  regularFilesAt,
  resolveCommit,
  UNKNOWN_REVISION,
} from "../git/index.ts";
import { DEFAULT_MAX_RULES, ModelError, blockedPaths, checkEvidence, citedPaths, citesInFiles, explainUnreadable, openModel, outboundItem, readSources, sendInRun, syncRequest, verifyDomain, verifySyncResponse } from "../model/index.ts";
import type { DroppedTest, KnownRule, Model, OutboundItem, PreparedRequest, SourceFile, SourceMap, SyncResponse } from "../model/index.ts";
import { keepGoverned, quoteLines } from "../model/domain.ts";
import { DEFAULT_EXCLUDE, STATE_DIR, matchesAnyGlob } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { DETACHED_BRANCH, readSyncFile, syncStart, writeBranchState } from "../review/sync-state.ts";
import { RunCancelledError, withRun } from "../runs/index.ts";
import type { OutboundPreview, Run, RunDocument, RunRecord, RunTrigger, RunUsage } from "../runs/index.ts";
import type { DocumentChange, EvidenceRejection, WriteSummary } from "../write/index.ts";
import { OFFLINE_REASON, evidenceOf, isCancel, mergeWrites, readRaw, writeModel } from "./document.ts";
import { hunkTouches, splitHunks } from "./hunks.ts";
import type { MatchedProposal, SuppressedProposal } from "./match.ts";
import { decideOutcomes } from "./outcomes.ts";
import type { DisputeNote, Outcomes } from "./outcomes.ts";
import { DEFAULT_BUDGET_BYTES, selectFiles } from "./plan.ts";
import { isSourcePath } from "./survey.ts";

export interface SyncOptions {
  /** Analyze from this commit instead of the checkpoint: a backfill, or the way across a gap (GIT-01, GIT-07). Any name Git resolves to a commit. */
  readonly from?: string | undefined;
  /** Record HEAD as the last synced commit and analyze nothing, whatever the checkpoint was. */
  readonly baseline?: boolean | undefined;
  /** Send without asking. */
  readonly yes?: boolean | undefined;
  /** Ask the model, show the diff and write nothing: no spec, no evidence and no checkpoint. */
  readonly dryRun?: boolean | undefined;
  /** Send nothing (PRV-02): the run ends after the plan and the preview, and the checkpoint stays. */
  readonly offline?: boolean | undefined;
  /** Write to spec files with uncommitted changes too (APP-04). */
  readonly allowDirty?: boolean | undefined;
  /** Instead of the model in project.toml. */
  readonly model?: string | undefined;
  /** New rules added per document in this run. Default 12. */
  readonly maxRules?: number | undefined;
  /** What one request may hold of the project, in bytes. Default `DEFAULT_BUDGET_BYTES`. */
  readonly budgetBytes?: number | undefined;
  /** The command line as typed, for the run record. */
  readonly args?: readonly string[] | undefined;
  /** `automatic` for a sync the workspace starts when HEAD moves (UI-09). */
  readonly trigger?: RunTrigger | undefined;
  /** Abort it to stop the run, as Ctrl-C does. `requestCancel` with the run's ID does the same from anywhere. */
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
  /**
   * Given by upkeep alone, which runs sync in a worktree of its own with HEAD
   * detached at the branch it follows (UPKEEP-03): the branch to name instead,
   * and the run is then recorded as `upkeep`, as verified when nothing had to
   * change (UPKEEP-08). It changes nothing else: sync itself still only reads
   * commits and writes to the folder it is given (GIT-01).
   */
  readonly upkeep?: { readonly branch: string } | undefined;
}

/** The reason recorded for an upkeep run that looked at all of a range and had nothing to change (UPKEEP-08). */
export const VERIFIED = "verified: the spec already says what the code does";

/** What a person is shown before anything is sent. */
export interface SyncPlan {
  /** Null when HEAD is detached. */
  readonly branch: string | null;
  readonly range: { readonly from: string; readonly to: string };
  /** Where `from` came from: this branch's checkpoint, another branch's that this one grew from, or `--from`. */
  readonly start: "checkpoint" | "inherited" | "from";
  /** Commits in the range. They are attribution and hints; the net diff decides (GIT-02). */
  readonly commits: number;
  /** Files that differ between the two trees, and those of them never read or not analyzed. */
  readonly changed: { readonly files: number; readonly specs: number; readonly excluded: number; readonly ignored: number; readonly notSource: number; readonly binary: number };
  /** Changed code no document covers (GIT-03). */
  readonly uncovered: readonly string[];
  readonly documents: readonly {
    readonly id: string;
    readonly path: string;
    readonly title: string;
    /** The changed files whose diff goes to the model for this document. */
    readonly files: readonly string[];
    /** Those of them that also go whole, as they are after the change. */
    readonly context: readonly string[];
    /** Rules the model is asked about. */
    readonly candidates: number;
    /** Rules asked about because a commit message or the changed code names them, or because the domain model links them to a concept or transition whose cited code changed (ONT-01). */
    readonly mentioned: readonly string[];
    /** Why nothing is sent for it; null when something is. The checkpoint then stays where it is. */
    readonly skipped: string | null;
    readonly uncommitted: boolean;
  }[];
}

export interface SyncApprovalRequest {
  readonly runId: string;
  readonly plan: SyncPlan;
  /** Every hunk and file that would go and the estimate; the same as the run record's `preview`. */
  readonly preview: OutboundPreview;
  /** Aborted when the run is cancelled while the question is open. */
  readonly signal: AbortSignal;
}

export type SyncEvent =
  /** The run exists and holds the lock. */
  | { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] }
  | { readonly type: "step"; readonly step: string }
  | { readonly type: "plan"; readonly plan: SyncPlan; readonly preview: OutboundPreview }
  /** A document was taken up (`running`) or dealt with (any other state). */
  | { readonly type: "document"; readonly index: number; readonly total: number; readonly document: SyncDocumentResult };

export interface SyncHooks {
  /**
   * Decides whether the previewed hunks and files may be sent. Not called with
   * `yes` or `offline`, or when nothing would be sent. Without it, and without
   * `yes`, nothing is sent. True sends; false ends the run as declined;
   * `{ pause }` ends it as paused with that reason, for an automatic sync over
   * its daily limit (UI-09). It may take as long as a person needs.
   */
  readonly approve?: (request: SyncApprovalRequest) => Promise<boolean | { readonly pause: string }>;
  readonly progress?: (event: SyncEvent) => void;
}

/** What became of one document the range touches. Rules are `doc#ID` addresses. */
export interface SyncDocumentResult {
  readonly id: string;
  readonly path: string;
  readonly state: RunDocument["state"];
  readonly message: string | null;
  /** Changed files sent for it. */
  readonly files: number;
  /** Observed rules rewritten in place, retired to History and added (GIT-05). */
  readonly rewritten: readonly string[];
  readonly retired: readonly string[];
  readonly added: readonly string[];
  /** Disputes raised on confirmed rules. */
  readonly disputed: readonly DisputeNote[];
  /** Rules already disputed whose record now describes a newer change. */
  readonly updated: readonly DisputeNote[];
  /** Disputes and known regressions cleared because the behavior is back. */
  readonly restored: Outcomes["restored"];
  /** Rules the model reported as still describing the code, and those asked about only because of a link of the domain model that it did not report on. */
  readonly unchanged: readonly string[];
  /** Requirements that cited no code, now implemented by lines this range wrote. */
  readonly implemented: readonly string[];
  /** Rules asked about on which there is no usable finding. Nothing is known about them: they are not clean (GIT-08). */
  readonly unreported: readonly string[];
  readonly leftAlone: Outcomes["leftAlone"];
  /** Not raised, because a person dismissed that change (GIT-06). */
  readonly suppressed: Outcomes["suppressed"];
  /** New behavior the document already has, and new behavior a person rejected (DOC-11). */
  readonly matched: readonly MatchedProposal[];
  readonly held: readonly SuppressedProposal[];
  readonly overLimit: Outcomes["overLimit"];
  /** Findings dropped because their evidence does not exist (GIT-04). */
  readonly rejected: readonly EvidenceRejection[];
  readonly droppedTests: readonly DroppedTest[];
}

/**
 * - `baseline`: HEAD was recorded as the last synced commit and nothing was analyzed (GIT-01).
 * - `up-to-date`: HEAD is the last synced commit. There was nothing to do and no run was recorded.
 * - `written`, `unchanged`: the range was analyzed; `unchanged` means no file had to change.
 * - `dry-run`: `write.diff` is what would be written. The checkpoint did not move.
 * - `declined`, `offline`, `paused`: nothing was sent.
 * - `gap`: the last synced commit is not an ancestor of HEAD; `--from` or `--baseline` is needed (GIT-07).
 * - `not-analyzed`: some of the range could not be analyzed or written; the checkpoint did not move (GIT-08).
 * - `failed`: something else went wrong; `errors` says what.
 * - `cancelled`: stopped on request. What was written before stays, and the checkpoint did not move.
 */
export type SyncOutcome = "baseline" | "up-to-date" | "written" | "unchanged" | "dry-run" | "declined" | "offline" | "paused" | "gap" | "not-analyzed" | "failed" | "cancelled";

export interface SyncReport {
  readonly command: "sync";
  readonly ok: boolean;
  readonly outcome: SyncOutcome;
  readonly reason: string | null;
  /** Null only for `up-to-date`. */
  readonly runId: string | null;
  /** HEAD: the commit synced to. */
  readonly revision: string;
  /** Null when HEAD is detached. */
  readonly branch: string | null;
  /** The commits analyzed; `from` is null for a baseline. Null for `up-to-date`. */
  readonly range: { readonly from: string | null; readonly to: string } | null;
  /**
   * The last synced commit of this branch before and after. It advances to
   * HEAD only when everything that had to be asked was answered and written.
   */
  readonly checkpoint: { readonly before: string | null; readonly after: string | null; readonly advanced: boolean };
  readonly provider: string;
  readonly model: string;
  /** Null when nothing was sent. A null cost is unknown, not zero. */
  readonly usage: RunUsage | null;
  readonly notices: readonly string[];
  readonly plan: SyncPlan | null;
  readonly preview: OutboundPreview | null;
  readonly documents: readonly SyncDocumentResult[];
  /** Everything the run wrote, or in a dry run would, with its diff (REV-04). */
  readonly write: WriteSummary;
  /** Changed code no document covers, with `documentCommand` to cover it (GIT-03). */
  readonly uncovered: readonly string[];
  readonly documentCommand: string | null;
  readonly notAnalyzed: readonly { readonly what: string; readonly reason: string }[];
  readonly errors: readonly { readonly message: string; readonly subject: string | null }[];
}

interface Selected {
  readonly document: SpecDocument;
  readonly files: Set<string>;
  /** True when its `paths` cover a changed file, so every rule is asked about. */
  byPaths: boolean;
  /** True when it is the first document to cover some changed file, so new behavior there is its to record. */
  owns: boolean;
  readonly mentioned: Set<string>;
}

/** What a request asks about one document. */
interface Part {
  readonly document: SpecDocument;
  readonly candidates: readonly KnownRule[];
}

/** One request: about one document, or about the rules of several that only the domain model links to the change. */
interface Prepared {
  readonly parts: readonly Part[];
  /** The selection behind a request about one document; null for the request about linked rules (ONT-01). */
  readonly selected: Selected | null;
  readonly files: readonly string[];
  readonly hunks: readonly OutboundItem[];
  readonly candidates: readonly KnownRule[];
  readonly request: PreparedRequest<SyncResponse>;
}

const short = (commit: string): string => commit.slice(0, 12);
const below = (root: string, file: string): boolean => file === root || file.startsWith(`${root}/`);
const ADDRESS = /[a-z][a-z0-9_.-]*#[A-Z][A-Z0-9_-]*/g;
/** Diffs read to look for rule addresses in code no document covers. Beyond this only covered files are read. */
const MAX_SCANNED_FILES = 500;
/** How many rules one sync asks about only because the domain model links them to what changed (ONT-01). */
const MAX_LINKED_RULES = 30;
const MAX_HINT_COMMITS = 30;
const MAX_MESSAGE_CHARS = 2000;

async function inParallel<T, R>(items: readonly T[], work: (item: T) => Promise<R>, width = 8): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const at = next++;
        results[at] = await work(items[at]!);
      }
    }),
  );
  return results;
}

/** The command that documents these files: by directory, so that one document covers what lies together. */
export function documentCommandFor(paths: readonly string[]): string | null {
  if (paths.length === 0) return null;
  const roots = [...new Set(paths.map((p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : p)))].sort();
  return `speckeeper document ${roots.map((r) => (/^[A-Za-z0-9_./@+-]+$/.test(r) ? r : `'${r.replaceAll("'", "'\\''")}'`)).join(" ")}`;
}

const emptyResult = (id: string, path: string, state: RunDocument["state"], message: string | null, files: number): SyncDocumentResult => ({
  id, path, state, message, files,
  rewritten: [], retired: [], added: [], disputed: [], updated: [], restored: [], unchanged: [], implemented: [], unreported: [], leftAlone: [], suppressed: [], matched: [], held: [], overLimit: [], rejected: [], droppedTests: [],
});

/**
 * Updates the specs from the commits since the last sync, as one recorded run.
 * Resolves with a report whatever the outcome, cancellation included. Throws
 * `LockHeldError` when another command is writing, and an `Error` for a wrong
 * option, a folder without Git or a name that is no commit, before any run
 * exists; throws what went wrong unexpectedly, after recording the run as failed.
 *
 * Never fetches, switches branches, stages or commits (GIT-01): where that is
 * wanted, upkeep does it around this function (src/upkeep). It reads
 * committed trees only: what is in the working tree and not committed does
 * not exist for it.
 */
export async function syncCommits(project: Project, options: SyncOptions = {}, hooks: SyncHooks = {}): Promise<SyncReport> {
  const maxRules = options.maxRules ?? DEFAULT_MAX_RULES;
  if (!Number.isSafeInteger(maxRules) || maxRules < 1) throw new Error("the rule limit must be a whole number from 1");
  if (options.from !== undefined && options.baseline) throw new Error("give --from or --baseline, not both");
  const budget = options.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const source = { projectRoot: project.projectRoot, specRoot: project.specRoot, exclude: project.configured ? project.exclude : DEFAULT_EXCLUDE };
  const model: Model = openModel(project, { model: options.model, offline: options.offline, env: options.env });
  const dryRun = options.dryRun === true;
  const emit = (event: SyncEvent): void => hooks.progress?.(event);

  const repository = await openRepository(project.projectRoot);
  if (repository === null) throw new Error("sync reads commits, and this folder is not in a Git repository");
  const headNow = await headCommit(repository);
  if (headNow === UNKNOWN_REVISION) throw new Error("there is no commit yet, so there is nothing to sync");
  const given = options.from === undefined ? null : await resolveCommit(repository, options.from);
  if (options.from !== undefined && given === null) throw new Error(`--from ${JSON.stringify(options.from)} does not name a commit in this repository`);
  const checkedOut = await currentBranch(repository);
  const key = checkedOut ?? DETACHED_BRANCH;
  const branch = options.upkeep?.branch ?? checkedOut;
  const branchName = branch === null ? "the detached HEAD" : `branch ${branch}`;

  const empty = (revision: string): WriteSummary => mergeWrites([], revision, dryRun, []);
  if (!options.baseline && given === null) {
    const start = await syncStart(repository, readSyncFile(project), key, headNow);
    if ((start.kind === "own" || start.kind === "inherited") && start.commit === headNow) {
      return {
        command: "sync", ok: true, outcome: "up-to-date", reason: `commit ${short(headNow)} is the last synced commit of ${branchName}; there is nothing new`,
        runId: null, revision: headNow, branch, range: null, checkpoint: { before: headNow, after: headNow, advanced: false },
        provider: model.provider, model: model.model, usage: null, notices: model.notices, plan: null, preview: null, documents: [], write: empty(headNow),
        uncovered: [], documentCommand: null, notAnalyzed: [], errors: [],
      };
    }
  }

  let plan: SyncPlan | null = null;
  let kind = "range" as "range" | "baseline" | "gap";
  let offline = false;
  let reason: string | null = null;
  let checkpointBefore: string | null = null;
  let checkpointAfter: string | null = null;
  let uncovered: string[] = [];
  const results: SyncDocumentResult[] = [];
  const writes: WriteSummary[] = [];
  let started: Run | undefined;

  await withRun(project, { command: options.upkeep ? "upkeep" : "sync", args: options.args ?? [], trigger: options.trigger, redact: model.redactor.text, now: options.now }, async (run) => {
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
      const head = run.record.revision;
      /** Says of an upkeep run that nothing had to change, when all of the range was looked at (UPKEEP-08). Null otherwise: such a run is not clean (GIT-08). */
      const verified = (): string | null =>
        options.upkeep && !dryRun && uncovered.length === 0 && run.record.notAnalyzed.length === 0 && writes.every((w) => w.filesWritten.length === 0) ? VERIFIED : null;
      const time = (options.now?.() ?? new Date()).toISOString();
      const state = readSyncFile(project);
      const own = state.branches[key] ?? null;
      checkpointBefore = checkpointAfter = own?.commit ?? null;
      /** Moves this branch's checkpoint. Only after everything else has been written (GIT-07). */
      const advance = (commit: string, paths: readonly string[]): void => {
        if (dryRun) return;
        writeBranchState(project, key, { commit, time, uncovered: [...paths] });
        checkpointAfter = commit;
      };

      // Where the range starts (GIT-01, GIT-07).
      let from: string;
      let startKind: SyncPlan["start"] = "checkpoint";
      let inherited: readonly string[] = [];
      const baseline = (): void => {
        kind = "baseline";
        run.commitRange(null, head);
        step("Recording the baseline");
        advance(head, []);
        end("succeeded", `${dryRun ? "dry run: would record" : "recorded"} commit ${short(head)} as the baseline of ${branchName}; nothing was analyzed`);
      };
      if (options.baseline) return baseline();
      if (given !== null) {
        from = given;
        startKind = "from";
      } else {
        const start = await syncStart(repository, state, key, head);
        if (start.kind === "none") return baseline();
        if (start.kind === "gap") {
          kind = "gap";
          run.commitRange(start.commit, head);
          const why = `the last synced commit ${short(start.commit)} of ${branchName} is not an ancestor of HEAD ${short(head)}, as after a force-push or a rebase, so what changed since cannot be told; run \`speckeeper sync --from <commit>\` to analyze from a commit you name, or \`speckeeper sync --baseline\` to start again from HEAD`;
          run.notAnalyzed(`${short(start.commit)}..${short(head)}`, "the last synced commit is not an ancestor of HEAD");
          return end("not-analyzed", why);
        }
        from = start.commit;
        if (start.kind === "inherited") {
          startKind = "inherited";
          inherited = state.branches[start.from]?.uncovered ?? [];
        }
      }
      run.commitRange(from, head);
      if (from === head) {
        advance(head, own?.uncovered ?? inherited);
        return end("succeeded", `commit ${short(head)} is where the range starts; there is nothing new`);
      }

      // The net change between the two trees (GIT-02). Nothing is opened before the exclusions have had their say (PRV-01).
      step("Reading the change");
      const changed = await changedFiles(repository, from, head);
      const code = changed.filter((f) => !below(project.specRoot, f.path) && !below(STATE_DIR, f.path));
      const blocked = await blockedPaths(source, code.map((f) => f.path));
      const readable = code.filter((f) => !blocked.has(f.path));
      const sources = readable.filter((f) => isSourcePath(f.path));
      const binary = sources.filter((f) => f.binary);
      const analyzable = sources.filter((f) => !f.binary);
      run.notAnalyzedAll(binary.map((f) => ({ what: f.path, reason: "it is a binary file, so what changed in it cannot be read" })));
      const status = new Map(analyzable.map((f) => [f.path, f.status]));

      const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
      const covering = set.documents.filter((d) => d.id !== null && d.meta !== null && (d.meta.paths ?? []).length > 0 && set.byId.get(d.id)!.length === 1);
      // The first is where new behavior goes. An implementation document covers code whose behavior another describes (NEW-14), so it comes last.
      const coveredBy = (path: string): SpecDocument[] => {
        const found = covering.filter((d) => matchesAnyGlob(d.meta!.paths!, path));
        return [...found.filter((d) => d.meta!.kind !== "implementation"), ...found.filter((d) => d.meta!.kind === "implementation")];
      };
      const selection = new Map<string, Selected>();
      const select = (document: SpecDocument): Selected => {
        const had = selection.get(document.path);
        if (had) return had;
        const made: Selected = { document, files: new Set(), byPaths: false, owns: false, mentioned: new Set() };
        selection.set(document.path, made);
        return made;
      };
      const nowUncovered: string[] = [];
      for (const { path, status: what } of analyzable) {
        const documents = coveredBy(path);
        documents.forEach((d, i) => {
          const s = select(d);
          s.files.add(path);
          s.byPaths = true;
          if (i === 0) s.owns = true;
        });
        if (documents.length === 0 && what !== "deleted") nowUncovered.push(path);
      }

      // Rules named in commit messages or in the changed code are asked about too (GIT-03).
      const scanned = analyzable.length <= MAX_SCANNED_FILES ? analyzable.map((f) => f.path) : [...new Set([...selection.values()].flatMap((s) => [...s.files]))];
      if (scanned.length < analyzable.length) run.notAnalyzed("rule addresses in code no document covers", `the range changes ${analyzable.length} files; only those a document covers were read`);
      const diffs = new Map((await inParallel(scanned, async (path): Promise<[string, string]> => [path, await fileDiff(repository, from, head, path)])).filter(([, diff]) => diff !== ""));
      const named = (text: string): { document: SpecDocument; id: string }[] =>
        (text.match(ADDRESS) ?? []).flatMap((match) => {
          const address = parseAddress(match);
          const found = address && address.localId !== null ? resolveAddress(set, address) : null;
          if (!found?.ok || !found.rule || found.rule.id === null || isBarePrefix(found.rule.id) || !activeRules(found.document).includes(found.rule)) return [];
          return [{ document: found.document, id: found.rule.id }];
        });
      const mention = (document: SpecDocument, id: string, files: readonly string[]): void => {
        const usable = files.filter((f) => diffs.has(f));
        if (usable.length === 0) return;
        const s = select(document);
        for (const f of usable) s.files.add(f);
        s.mentioned.add(id);
      };
      for (const [path, diff] of diffs) for (const { document, id } of named(diff)) mention(document, id, [path]);
      const commits = await rangeCommits(repository, from, head);
      for (const commit of commits) {
        const rules = named(commit.message);
        if (rules.length === 0) continue;
        const files = await commitFiles(repository, commit.id);
        for (const { document, id } of rules) mention(document, id, files);
      }

      // Rules the domain model links to what changed are asked about too, wherever their document's code is (ONT-01).
      // Only code the Model cites decides: a transition or a concept is touched when a changed hunk reaches into it. From a
      // touched transition come its rules and the invariants of its concept, from a touched concept its invariants and the
      // rules of the transitions on it, and no step further, so that a concept everything is about cannot turn a small
      // change into an audit.
      const domain = set.domain;
      const linked = new Map<string, Set<string>>();
      if (domain) {
        const cited = evidenceOf(evidence, domain.document.id!)?.domain;
        const entries = [...Object.values(cited?.concepts ?? {}), ...Object.values(cited?.transitions ?? {})];
        const citedFiles = [...new Set(entries.flatMap((e) => e.sources.map((src) => src.path)))].filter((f) => diffs.has(f));
        const [then, now] = await Promise.all([readSources(source, from, citedFiles, model.redactor), readSources(source, head, citedFiles, model.redactor)]);
        const hunksOf = new Map(citedFiles.map((f) => [f, splitHunks(diffs.get(f)!)]));
        const place = (tree: SourceMap, src: SourceReference): readonly [number, number] | null => {
          const file = tree.get(src.path);
          return file?.ok && src.quote !== undefined ? quoteLines(file.item.text, src.quote, src.lines[0]) : null;
        };
        /** The quote says where the code is; the recorded lines may be from an older commit. */
        const isTouched = (src: SourceReference): boolean => {
          const hunks = hunksOf.get(src.path) ?? [];
          if (hunks.length === 0) return false;
          const before = place(then, src);
          const after = before === null ? place(now, src) : null;
          return hunks.some((h) => (after !== null ? hunkTouches(h, "after", after) : hunkTouches(h, "before", before ?? src.lines)));
        };
        const touchedFiles = (sources: readonly SourceReference[] | undefined): string[] => [...new Set((sources ?? []).filter(isTouched).map((src) => src.path))];
        const link = (refs: readonly { readonly value: string }[], files: readonly string[]): void => {
          for (const ref of refs) {
            const address = pointerInForce(set, ref.value);
            if (address === null) continue;
            const { documentId, localId } = parseAddress(address)!;
            const had = selection.get(set.byId.get(documentId)![0]!.path);
            if (had && (had.byPaths || had.mentioned.has(localId!))) continue;
            const known = linked.get(address) ?? new Set<string>();
            for (const f of files) known.add(f);
            linked.set(address, known);
          }
        };
        // Transitions first: when the limit cuts, what is nearest to the change stays.
        for (const t of domain.model.transitions) {
          const files = touchedFiles(cited?.transitions[t.slug]?.sources);
          if (files.length === 0) continue;
          link(t.rules, files);
          link(domain.model.concepts.find((c) => c.slug === t.concept.value)?.invariants ?? [], files);
        }
        for (const c of domain.model.concepts) {
          const files = touchedFiles(cited?.concepts[c.slug]?.sources);
          if (files.length === 0) continue;
          link(c.invariants, files);
          for (const t of domain.model.transitions) if (t.concept.value === c.slug) link(t.rules, files);
        }
        const over = [...linked.keys()].slice(MAX_LINKED_RULES);
        for (const address of over) linked.delete(address);
        if (over.length > 0) run.notAnalyzed("rules the domain model links to what changed", `${over.length} more than the ${MAX_LINKED_RULES} one sync asks about on that ground were not asked about: ${over.join(", ")}`);
      }

      // What goes to the model, per document: the diff of its changed files, then those files whole while they fit.
      step("Reading files", { total: analyzable.length });
      const selected = [...selection.values()].sort((a, b) => (a.document.path < b.document.path ? -1 : 1));
      const wanted = [...new Set([...selected.flatMap((s) => [...s.files]), ...[...linked.values()].flatMap((files) => [...files])])].filter((f) => diffs.has(f));
      const after = await readSources(source, head, wanted.filter((f) => status.get(f) !== "deleted"), model.redactor);
      const unreadable = new Set<string>();
      for (const [path, file] of after) {
        if (file.ok) continue;
        unreadable.add(path);
        run.notAnalyzed(path, `${explainUnreadable(file.reason)}, so its change was not analyzed`);
      }
      const hunkItems = new Map(wanted.filter((f) => !unreadable.has(f)).map((f) => [f, outboundItem({ path: f, kind: "hunk", text: diffs.get(f)! }, model.redactor)]));
      const dirty = await fileStates(repository, [...new Set([...selected.map((s) => s.document.path), ...[...linked.keys()].map((a) => set.byId.get(parseAddress(a)!.documentId)![0]!.path)])]);
      const eligibleOf = (document: SpecDocument) => activeRules(document).filter((r) => r.id !== null && !isBarePrefix(r.id) && document.rules.filter((x) => x.id === r.id).length === 1);
      const known = (document: SpecDocument, rules: ReturnType<typeof eligibleOf>): KnownRule[] => rules.map((r) => ({ doc: document.id!, id: r.id!, text: r.text, examples: examplesFor(document, r).map((e) => e.text) }));
      const isUncommitted = (document: SpecDocument): boolean => (dirty.get(document.path) ?? "clean") !== "clean";
      const unwritable = (document: SpecDocument): string | null =>
        set.readOnlyPaths.has(document.path) || !document.writable
          ? "the document has errors and cannot be written to; run `speckeeper check`"
          : isUncommitted(document) && !options.allowDirty
            ? "the document has uncommitted changes; commit it or pass --allow-dirty"
            : null;

      const modelYaml = domain?.document.modelBlock?.yaml ?? null;
      const prepared: Prepared[] = [];
      const shown: SyncPlan["documents"][number][] = [];
      for (const s of selected) {
        const { document } = s;
        const files = [...s.files].filter((f) => hunkItems.has(f)).sort();
        if (files.length === 0) continue;
        const eligible = eligibleOf(document);
        const asked = s.byPaths ? eligible : eligible.filter((r) => s.mentioned.has(r.id!));
        const candidates = known(document, asked);
        if (candidates.length === 0 && !s.owns) continue;
        // Tests first, then interfaces, as `document` sends them.
        const hunks = selectFiles(files.map((f) => hunkItems.get(f)!), Number.MAX_SAFE_INTEGER).sent;
        const size = hunks.reduce((n, h) => n + h.bytes, 0);
        const blockedBy = unwritable(document);
        const skipped =
          blockedBy !== null
            ? blockedBy
            : size > budget
              ? `the change to the code it covers is ${size} bytes, more than the ${budget} one request holds; run \`speckeeper document\` on that code and then \`speckeeper sync --baseline\``
              : null;
        const whole = files.flatMap((f) => {
          const file: SourceFile | undefined = after.get(f);
          return file?.ok ? [file.item] : [];
        });
        const context = skipped === null ? selectFiles(whole, budget - size).sent : [];
        if (skipped === null) {
          const hints = (await rangeCommits(repository, from, head, { paths: files, limit: MAX_HINT_COMMITS })).map((c) => ({ id: c.id, message: c.message.slice(0, MAX_MESSAGE_CHARS) }));
          const request = model.prepare(syncRequest, {
            hunks,
            files: context,
            candidates,
            documents: s.owns ? [{ id: document.id!, title: document.meta!.title, paths: document.meta!.paths ?? [] }] : [],
            commits: hints,
            // Only where the document's own code changed: that is where a type, a state or a transition can have.
            ...(modelYaml !== null && s.byPaths ? { domain: modelYaml } : {}),
          });
          prepared.push({ parts: [{ document, candidates }], selected: s, files, hunks, candidates, request });
        }
        shown.push({
          id: document.id!,
          path: document.path,
          title: document.meta!.title,
          files: skipped === null ? hunks.map((h) => h.path) : [],
          context: context.map((c) => c.path),
          candidates: candidates.length,
          mentioned: [...s.mentioned].sort(),
          skipped,
          uncommitted: isUncommitted(document),
        });
        results.push(emptyResult(document.id!, document.path, skipped === null ? "pending" : "skipped", skipped, skipped === null ? files.length : 0));
      }
      // The linked rules go out together in one more request: only whether each still holds, given the change to the code
      // the Model cites (ONT-01). The code of their documents did not change, so what cannot be asked is said and holds
      // nothing up.
      const linkedTo = new Map<SpecDocument, { ids: Set<string>; files: Set<string> }>();
      for (const [address, files] of linked) {
        const { documentId, localId } = parseAddress(address)!;
        const document = set.byId.get(documentId)![0]!;
        const usable = [...files].filter((f) => hunkItems.has(f));
        if (usable.length === 0 || !eligibleOf(document).some((r) => r.id === localId)) continue;
        const had = linkedTo.get(document) ?? { ids: new Set<string>(), files: new Set<string>() };
        had.ids.add(localId!);
        for (const f of usable) had.files.add(f);
        linkedTo.set(document, had);
      }
      const notChecked = (document: SpecDocument, why: string): void => {
        linkedTo.delete(document);
        run.notAnalyzed(document.id!, `its rules that the domain model links to what changed were not checked: ${why}`);
      };
      for (const document of [...linkedTo.keys()]) {
        const why = unwritable(document) ?? shown.find((d) => d.path === document.path)?.skipped ?? null;
        if (why !== null) notChecked(document, why);
      }
      const linkedFiles = [...new Set([...linkedTo.values()].flatMap((l) => [...l.files]))].sort();
      const linkedHunks = selectFiles(linkedFiles.map((f) => hunkItems.get(f)!), Number.MAX_SAFE_INTEGER).sent;
      const linkedSize = linkedHunks.reduce((n, h) => n + h.bytes, 0);
      if (linkedSize > budget) for (const document of [...linkedTo.keys()]) notChecked(document, `the change is ${linkedSize} bytes, more than the ${budget} one request holds`);
      if (linkedTo.size > 0) {
        const parts = [...linkedTo].sort(([a], [b]) => (a.path < b.path ? -1 : 1)).map(([document, l]): Part => ({ document, candidates: known(document, eligibleOf(document).filter((r) => l.ids.has(r.id!))) }));
        const candidates = parts.flatMap((p) => p.candidates);
        prepared.push({ parts, selected: null, files: linkedFiles, hunks: linkedHunks, candidates, request: model.prepare(syncRequest, { hunks: linkedHunks, files: [], candidates, documents: [], commits: [], linkedOnly: true }) });
        for (const p of parts) {
          const { ids, files } = linkedTo.get(p.document)!;
          const at = shown.findIndex((d) => d.path === p.document.path);
          const had = shown[at];
          if (had) {
            // Here for a rule named in the change as well, which has a request of its own.
            shown[at] = { ...had, files: [...new Set([...had.files, ...files])], candidates: had.candidates + p.candidates.length, mentioned: [...new Set([...had.mentioned, ...ids])].sort() };
            continue;
          }
          shown.push({ id: p.document.id!, path: p.document.path, title: p.document.meta!.title, files: [...files].sort(), context: [], candidates: p.candidates.length, mentioned: [...ids].sort(), skipped: null, uncommitted: isUncommitted(p.document) });
          results.push(emptyResult(p.document.id!, p.document.path, "pending", null, files.size));
        }
      }
      const held = shown.filter((d) => d.skipped !== null);
      run.notAnalyzedAll(held.map((d) => ({ what: d.id, reason: d.skipped! })));

      // Code no document covers: what sync saw before that is still so, and what this range adds (GIT-03).
      const before = own?.uncovered ?? inherited;
      const there = await regularFilesAt(repository, head, before);
      const stale = await blockedPaths(source, before);
      uncovered = [...new Set([...before.filter((p) => there.has(p) && !stale.has(p) && coveredBy(p).length === 0), ...nowUncovered])].sort();

      plan = {
        branch,
        range: { from, to: head },
        start: startKind,
        commits: await countCommits(repository, from, head),
        changed: {
          files: changed.length,
          specs: changed.length - code.length,
          excluded: [...blocked.values()].filter((r) => r !== "ignored").length,
          ignored: [...blocked.values()].filter((r) => r === "ignored").length,
          notSource: readable.length - sources.length,
          binary: binary.length,
        },
        uncovered,
        documents: shown,
      };
      const count = (n: number): string => `${n} changed ${n === 1 ? "file" : "files"}`;
      run.documents(...shown.map((d) => ({ path: d.path, id: d.id, state: d.skipped === null ? ("pending" as const) : ("skipped" as const), message: d.skipped ?? count(d.files.length) })));
      const update = (path: string, change: Partial<SyncDocumentResult>): SyncDocumentResult => {
        const at = results.findIndex((r) => r.path === path);
        return (results[at] = { ...results[at]!, ...change });
      };

      // The outbound preview and its approval (PRV-02, GIT-08, UI-08). What is shown is what is sent.
      let preview = model.preview(prepared.map((p) => p.request));
      const settle = (approval: OutboundPreview["approval"]): void => {
        preview = { ...preview, approval };
        run.preview(preview);
      };
      const stays = `the last synced commit stays at ${short(from)}`;
      if (prepared.length === 0) {
        // Nothing to ask: spec-only changes, excluded paths, code no document covers.
        settle("not-required");
        emit({ type: "plan", plan, preview });
        if (held.length > 0) {
          if (own && !dryRun) writeBranchState(project, key, { ...own, uncovered });
          return end("not-analyzed", `${held.length} ${held.length === 1 ? "document was" : "documents were"} skipped, so ${stays}`);
        }
        advance(head, uncovered);
        return end("succeeded", dryRun ? "dry run: nothing was written" : verified());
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
        step("Waiting for approval to send the change");
        run.throwIfCancelled();
        const cancelled = new Promise<never>((_, reject) => run.signal.addEventListener("abort", () => reject(new RunCancelledError()), { once: true }));
        cancelled.catch(() => {});
        const answer = hooks.approve ? await Promise.race([hooks.approve({ runId: run.id, plan, preview, signal: run.signal }), cancelled]) : false;
        settle(answer === true ? "approved" : "declined");
        if (typeof answer === "object") return end("paused", answer.pause);
        if (!answer) return end("declined", "what would be sent was not approved");
      }

      /**
       * Writes what an answer says the change did to the `Model`. An entry may cite the files of its request as they are
       * after the change and point to the rules that request was about; an entry is taken out only when none of the code
       * recorded for it is there any more. An entry that points to a confirmed or disputed rule stays as it is: that rule says
       * what should be, and only a citation of code that is gone is dropped from it. What does not hold is dropped and named, and the rest is written.
       */
      const updateModel = async (proposed: NonNullable<SyncResponse["domain"]>, p: Prepared, afterOf: SourceMap): Promise<void> => {
        const [now, evidenceNow] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
        if (!now.domain) return;
        const verified = verifyDomain(proposed, { addresses: new Set(p.candidates.map((c) => formatAddress(c.doc, c.id))), current: now.domain.model, cite: citesInFiles(afterOf), notAmong: "it is not one of the rules this request was about" });
        const { kept: checked, held } = keepGoverned(verified, now.domain.model, (pointers) => {
          for (const pointer of pointers) {
            const inForce = pointerInForce(now, pointer);
            const { documentId, localId } = parseAddress(inForce ?? "") ?? {};
            const rule = documentId === undefined ? undefined : activeRules(now.byId.get(documentId)![0]!).find((r) => r.id === localId);
            if (rule?.label === "confirmed" || rule?.label === "disputed") return { address: inForce!, label: rule.label };
          }
          return null;
        });
        const dropped = [...checked.dropped];
        const recorded = evidenceOf(evidenceNow, now.domain.document.id!)?.domain;
        const gone: typeof checked.removed = [];
        for (const r of checked.removed) {
          const sources = r.type === "actor" ? [] : ((r.type === "concept" ? recorded?.concepts[r.slug] : recorded?.transitions[r.slug])?.sources ?? []);
          const what = `${r.type} ${r.slug}, removal`;
          if (sources.length === 0) {
            dropped.push({ what, reason: "no code is recorded for it, so a program cannot tell that it is gone" });
            continue;
          }
          const files = await readSources(source, head, [...new Set(sources.map((src) => src.path))], model.redactor);
          const still = sources.find((src) => src.quote !== undefined && !("code" in checkEvidence(files, { path: src.path, lines: [src.lines[0], src.lines[1]], quote: src.quote })));
          if (still) dropped.push({ what, reason: `the code recorded for it is still at ${still.path}:${still.lines[0]}-${still.lines[1]}` });
          else gone.push(r);
        }
        const concepts = [...checked.concepts];
        const transitions = [...checked.transitions];
        for (const h of held) {
          const sources = (h.type === "concept" ? recorded?.concepts[h.slug] : h.type === "transition" ? recorded?.transitions[h.slug] : undefined)?.sources ?? [];
          const files = await readSources(source, head, sources.map((src) => src.path), model.redactor);
          const cite = citesInFiles(files);
          const lost = sources.filter((src) => src.quote !== undefined && typeof cite({ path: src.path, lines: [src.lines[0], src.lines[1]], quote: src.quote }) === "string");
          const left = sources.flatMap((src) => (src.quote === undefined || lost.includes(src) ? [] : [{ path: src.path, lines: [src.lines[0], src.lines[1]] as [number, number], quote: src.quote }]));
          const concept = now.domain.model.concepts.find((c) => c.slug === h.slug);
          const transition = now.domain.model.transitions.find((t) => t.slug === h.slug);
          const cuts = lost.length > 0;
          if (cuts && h.type === "concept" && concept && !concepts.some((c) => c.slug === h.slug)) concepts.push({ slug: h.slug, kind: concept.kind, sources: left });
          if (cuts && h.type === "transition" && transition && !transitions.some((t) => t.slug === h.slug)) transitions.push({ slug: h.slug, concept: transition.concept.value, sources: left });
          dropped.push({ what: h.what, reason: cuts ? `${h.reason}; only its citation of ${lost.map((src) => `${src.path}:${src.lines[0]}-${src.lines[1]}`).join(", ")}, which no longer holds, was dropped` : h.reason });
        }
        const wrote = await writeModel(project, { ...checked, concepts, transitions, removed: gone }, { run, dryRun, yes: true, allowDirty: options.allowDirty === true });
        writes.push(...wrote.writes);
        run.rejectEvidence([...dropped, ...wrote.dropped].map((d) => ({ rule: `the domain model, ${d.what}`, reason: d.reason })));
      };

      // One request and check at a time and one write per document, so that stopping between two leaves whole documents (UI-06).
      const unanswered = new Set<string>();
      const order = shown.filter((d) => d.skipped === null).map((d) => d.path);
      const total = order.length;
      for (const [index, p] of prepared.entries()) {
        run.throwIfCancelled();
        const prior = new Map(p.parts.map(({ document: { path } }) => [path, results.find((r) => r.path === path)!]));
        const say = (path: string, change: Partial<SyncDocumentResult>): void => emit({ type: "document", index: order.indexOf(path), total, document: update(path, change) });
        step("Syncing", { detail: p.parts.map(({ document }) => document.id!).join(", "), done: order.indexOf(p.parts[0]!.document.path), total });
        for (const { document } of p.parts) {
          run.documents({ path: document.path, state: "running" });
          say(document.path, { state: "running" });
        }
        const settle = (path: string, docState: RunDocument["state"], message: string | null, more: Partial<SyncDocumentResult> = {}): void => {
          const had = prior.get(path)!;
          // A document with a request of its own before this one keeps what that found.
          const again = had.state !== "pending";
          const keeps = again && had.state !== "unchanged" && (docState === "unchanged" || docState === "written");
          const lists = again ? Object.fromEntries(Object.entries(more).map(([name, value]) => [name, Array.isArray(value) ? [...(had[name as keyof SyncDocumentResult] as unknown[]), ...value] : value])) : more;
          const ended = keeps ? { state: had.state, message: had.message } : { state: docState, message };
          run.documents({ path, ...ended });
          say(path, { ...ended, ...lists });
        };

        let answer;
        try {
          answer = await sendInRun(run, model, p.request);
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          for (const { document } of p.parts) {
            const id = document.id!;
            run.notAnalyzed(id, e.message);
            settle(document.path, "not-analyzed", e.message);
            unanswered.add(document.path);
          }
          // A provider that is not there will not be there for the next document either.
          if (e.kind === "unavailable" || e.kind === "offline") {
            for (const { document } of prepared.slice(index + 1).flatMap((rest) => rest.parts)) {
              update(document.path, { state: "not-analyzed", message: "the model could not be asked" });
              unanswered.add(document.path);
            }
            break;
          }
          continue;
        }

        // Evidence is checked against the changed files of this request (GIT-04): removed behavior against the tree before.
        const afterOf: SourceMap = new Map(p.files.map((f): [string, SourceFile] => [f, after.get(f) ?? { ok: false, reason: "not-found" }]));
        // New behavior belongs to the document whose code changed, which is asked by itself: here it was not asked for.
        if (p.selected === null) answer = { ...answer, response: { ...answer.response, findings: answer.response.findings.filter((f) => f.kind !== "behavior_new") } };
        const removedFrom = citedPaths(answer.response).before.filter((f) => p.files.includes(f));
        const beforeOf = removedFrom.length > 0 ? await readSources(source, from, removedFrom, model.redactor) : new Map<string, SourceFile>();
        const verified = verifySyncResponse(answer.response, { after: afterOf, before: beforeOf, candidates: p.candidates.map((c) => ({ doc: c.doc, id: c.id })), documents: p.selected?.owns ? [p.selected.document.id!] : [] });
        run.rejectEvidence(verified.rejected.map(({ rule, reason: why }) => ({ rule, reason: why })));
        if (p.selected !== null && verified.unreported.length > 0) {
          run.notAnalyzed(p.selected.document.id!, `the model did not report on ${verified.unreported.length} of ${p.candidates.length} ${p.candidates.length === 1 ? "rule" : "rules"}: ${verified.unreported.map((a) => a.slice(a.indexOf("#") + 1)).join(", ")}`);
        }

        // What the change did to the domain model (ONT-01): checked like everything else and written at once, with nobody asked.
        if (answer.response.domain && modelYaml !== null && p.selected?.byPaths) await updateModel(answer.response.domain, p, afterOf);

        for (const { document, candidates } of p.parts) {
          const id = document.id!;
          const path = document.path;
          const settled = (docState: RunDocument["state"], message: string | null, more: Partial<SyncDocumentResult> = {}): void => settle(path, docState, message, more);
          const rejected = verified.rejected.filter((r) => p.selected !== null || r.doc === id).map(({ rule, reason: why }) => ({ rule, reason: why }));
          const silent = verified.unreported.filter((a) => candidates.some((c) => formatAddress(c.doc, c.id) === a));
          const file = evidenceOf(evidence, id);
          const rejectedPaths = [...new Set((file?.rejected ?? []).flatMap((r) => r.sources.map((src) => src.path)))];
          const raw = rejectedPaths.length > 0 ? await readRaw(source, head, rejectedPaths) : new Map<string, string>();
          const attributed = new Map<string, string>();
          const outcomes = await decideOutcomes(document, file, verified.findings.filter((f) => f.doc === id), {
            commit: head,
            time,
            model: answer.model,
            hunks: new Map(p.hunks.map((h) => [h.path, splitHunks(h.text)])),
            after: (at) => {
              const found = afterOf.get(at);
              return found?.ok ? found.item.text : null;
            },
            source: (at) => raw.get(at) ?? null,
            commitOf: async (at) => {
              if (!attributed.has(at)) attributed.set(at, (await lastCommitTouching(repository, from, head, at)) ?? head);
              return attributed.get(at)!;
            },
            maxRules,
          });
          if (outcomes.overLimit.length > 0) run.notAnalyzed(id, `${outcomes.overLimit.length} more new ${outcomes.overLimit.length === 1 ? "rule was" : "rules were"} reported than the ${maxRules} one run adds to a document`);
          const found: Partial<SyncDocumentResult> = {
            restored: outcomes.restored, unchanged: p.selected === null ? [...outcomes.unchanged, ...silent] : outcomes.unchanged, implemented: outcomes.implemented, unreported: p.selected === null ? [] : silent, leftAlone: outcomes.leftAlone, suppressed: outcomes.suppressed,
            matched: outcomes.matched, held: outcomes.held, overLimit: outcomes.overLimit, rejected, droppedTests: p.selected === null ? verified.droppedTests.filter((t) => t.rule.startsWith(`${id}#`)) : verified.droppedTests,
          };
          if (outcomes.steps.length === 0 && Object.keys(outcomes.evidence).length === 0) {
            settled("unchanged", null, found);
            continue;
          }

          const change: DocumentChange = { path, steps: outcomes.steps, evidence: outcomes.evidence };
          const summary = dryRun
            ? await run.wouldApply({ documents: [change] }, { allowDirty: options.allowDirty === true })
            : await run.apply({ documents: [change] }, { allowDirty: options.allowDirty === true });
          writes.push(summary);
          const did = { ...found, rewritten: summary.rules.rewritten, retired: summary.rules.retired, added: summary.rules.added };
          const raised = new Set(summary.rules.disputed);
          const skippedFile = summary.filesSkipped.find((f) => f.path === path) ?? summary.filesSkipped[0];
          if (skippedFile) {
            if (skippedFile.reason !== "uncommitted-changes" && dryRun) run.error(skippedFile.message, path);
            settled(skippedFile.reason === "uncommitted-changes" ? "skipped" : "failed", skippedFile.message, found);
          } else {
            const more = { ...did, disputed: outcomes.disputed.filter((d) => raised.has(d.address)), updated: outcomes.updated };
            const wrote = summary.filesWritten.length > 0;
            settled(dryRun || !wrote ? "unchanged" : "written", dryRun && wrote ? "dry run: nothing was written" : null, more);
          }
        }
      }

      // The checkpoint moves only when the whole range was dealt with (GIT-07, GIT-08).
      run.step("Finished", { done: total, total });
      const unwritten = writes.filter((w) => w.outcome === "declined" || w.filesSkipped.length > 0).length + held.length;
      const complete = unanswered.size === 0 && unwritten === 0 && run.record.errors.length === 0;
      if (complete) advance(head, uncovered);
      else if (own && !dryRun) writeBranchState(project, key, { ...own, uncovered });
      if (unanswered.size > 0) end("not-analyzed", `the model gave no usable answer for ${unanswered.size} of ${total} ${total === 1 ? "document" : "documents"}, so ${stays}`);
      else if (unwritten > 0) end("not-analyzed", `${unwritten} ${unwritten === 1 ? "document was" : "documents were"} not updated, so ${stays}`);
      else if (dryRun && run.record.errors.length === 0) end("succeeded", "dry run: nothing was written");
      else if (complete && verified() !== null) end("succeeded", verified());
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
  const outcome: SyncOutcome =
    final.outcome === "succeeded"
      ? kind === "baseline"
        ? "baseline"
        : dryRun
          ? "dry-run"
          : write.filesWritten.length > 0
            ? "written"
            : "unchanged"
      : final.outcome === "declined"
        ? offline
          ? "offline"
          : "declined"
        : final.outcome === "not-analyzed"
          ? kind === "gap"
            ? "gap"
            : "not-analyzed"
          : final.outcome === "cancelled" || final.outcome === "paused"
            ? final.outcome
            : "failed";
  const documents = results.map((r) => (r.state === "pending" || r.state === "running" ? { ...r, state: final.documents.find((d) => d.path === r.path)?.state ?? r.state } : r));
  return {
    command: "sync",
    ok: outcome === "baseline" || outcome === "written" || outcome === "unchanged" || outcome === "dry-run" || outcome === "offline",
    outcome,
    reason: final.outcomeReason ?? reason,
    runId: final.id,
    revision: final.revision,
    branch,
    range: final.commitRange,
    checkpoint: { before: checkpointBefore, after: checkpointAfter, advanced: checkpointAfter !== checkpointBefore },
    provider: final.provider ?? model.provider,
    model: final.model ?? model.model,
    usage: final.usage,
    notices: model.notices,
    plan,
    preview: final.preview,
    documents,
    write,
    uncovered,
    documentCommand: documentCommandFor(uncovered),
    notAnalyzed: final.notAnalyzed,
    errors: final.errors,
  };
}
