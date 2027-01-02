import { join } from "node:path";
import { buildSpecSet, loadSpecSet, usedLocalIds } from "../documents/index.ts";
import type { Diagnostic, SpecLocation, SpecSet } from "../documents/index.ts";
import { evidencePath, everyDocumentRead, isEmptyEvidence, loadEvidence, serializeEvidence } from "../evidence/index.ts";
import type { EvidenceRepair } from "../evidence/index.ts";
import { fileStates, headCommit, openRepository } from "../git/index.ts";
import { readIfExists, replaceFile, sameBytes } from "./atomic.ts";
import type { WriteObserver } from "./atomic.ts";
import { unifiedDiff } from "./diff.ts";
import { acquireLock } from "./lock.ts";
import { noteOwnWrites, ownWrites, sameAsOwn } from "./own.ts";
import type { ProjectLock } from "./lock.ts";
import { PathRejectedError, checkWritePath } from "./paths.ts";
import { blockedMessage, planDocument, projectLocalIds } from "./plan.ts";
import type { Actor, DocumentChange, FilePlan, PlanContext, PlanResult } from "./plan.ts";
import { summarizeRules } from "./summary.ts";
import type { EvidenceRejection, SkippedFile, WriteSummary } from "./summary.ts";

export interface WriteRequest {
  /** At most one per path. */
  readonly documents: readonly DocumentChange[];
  /** Also drop evidence of documents that no longer exist. For `check --fix`. */
  readonly dropOrphanEvidence?: boolean;
}

/** A document about to be written. */
export interface PlannedDocument {
  readonly path: string;
  readonly id: string;
}

export interface WriteOptions {
  /** The command's name, shown to a second command that finds the project locked. */
  readonly command: string;
  /** Who decided on these changes. Default `tool`, which may change observed, unedited rules only. */
  readonly actor?: Actor;
  /** Return the summary and diff and write nothing, not even a lock. */
  readonly dryRun?: boolean;
  /** Write without asking when there is no Git to undo with. */
  readonly yes?: boolean;
  /** Write to spec files with uncommitted changes too. */
  readonly allowDirty?: boolean;
  /**
   * Without `allowDirty`: also write to a spec file with uncommitted changes
   * when it still holds, byte for byte, what SpecKeeper itself last wrote to
   * it (see `own.ts`). A file a person has edited since is still left alone.
   * For a caller that makes many writes in a row to files nobody commits in
   * between, such as an agent documenting a project.
   */
  readonly ownWritesAreClean?: boolean;
  /** Keep the record `ownWritesAreClean` reads, in `.speckeeper/local/`. A run does; a bare write leaves nothing but its files. */
  readonly recordOwnWrites?: boolean;
  /** Asked once, with the whole diff, when there is no Git and no `yes`. Without it such a write is declined. */
  readonly confirm?: (diff: string) => Promise<boolean>;
  /** A lock taken with `acquireLock` before longer work. Without it one is held for this call. */
  readonly lock?: ProjectLock;
  /** Passed through to the summary. */
  readonly evidenceRejected?: readonly EvidenceRejection[];
  readonly now?: () => Date;
  /**
   * Called once, after any consent and right before the first file is
   * written, with what is about to be written. Nothing is written if it
   * throws. Not called when there is nothing to write.
   */
  readonly beforeWrite?: (planned: WriteSummary, documents: readonly PlannedDocument[]) => void;
  readonly observe?: WriteObserver;
}

const MAX_ATTEMPTS = 5;

/** An evidence file changed on its own. */
interface EvidenceDrop {
  readonly path: string;
  readonly base: Uint8Array;
  readonly next: Uint8Array | null;
  readonly repair: EvidenceRepair;
}

/**
 * The one way anything is written to a project (APP-02 to APP-06, APP-08).
 *
 * Each document stands alone: it is planned from its present bytes,
 * validated, and written Markdown first and evidence second, each by rename.
 * A document that cannot be written is skipped and named in the summary, and
 * the others go ahead. Throws `LockHeldError` when another command is
 * writing; throws for a mistake in the request, such as malformed evidence.
 */
export async function applyChanges(project: SpecLocation, request: WriteRequest, options: WriteOptions): Promise<WriteSummary> {
  const paths = request.documents.map((d) => d.path);
  const twice = paths.find((p, i) => paths.indexOf(p) !== i);
  if (twice !== undefined) throw new Error(`two changes for ${twice}; give one with all its steps`);
  if (options.dryRun) return run(project, request, options);
  if (options.lock) {
    if (!options.lock.isHeld() || options.lock.projectRoot !== project.projectRoot) throw new Error("the lock given is not held for this project");
    return run(project, request, options);
  }
  const lock = acquireLock(project, options.command);
  try {
    return await run(project, request, options);
  } finally {
    lock.release();
  }
}

async function run(project: SpecLocation, request: WriteRequest, options: WriteOptions): Promise<WriteSummary> {
  const repository = await openRepository(project.projectRoot);
  const context: PlanContext = {
    actor: options.actor ?? "tool",
    commit: await headCommit(repository),
    time: (options.now?.() ?? new Date()).toISOString(),
  };
  const skipped: SkippedFile[] = [];
  const skip = (path: string, reason: SkippedFile["reason"], message: string): void => void skipped.push({ path, reason, message });
  const read = (path: string): Uint8Array | null => readIfExists(join(project.projectRoot, path));
  const readEvidence = (path: string): Uint8Array | null => {
    checkWritePath(project, path, "state");
    return read(path);
  };

  // Plan every document from the bytes it has now.
  const set = await loadSpecSet(project);
  const changes = new Map(request.documents.map((d) => [d.path, d]));
  // Numbers are allocated over the whole project, under the lock (ADDR-04). Each document's plan sees the IDs the plans
  // before it gave out, and keeps what it saw, so that planning it again on newer bytes gives the same IDs.
  const added = request.documents.flatMap((d) => d.steps ?? []).flatMap((s) => (s.operation.op === "add" && s.operation.id !== undefined ? [s.operation.id] : []));
  const allocates = request.documents.some((d) => (d.steps ?? []).some(({ operation: o }) => o.op === "supersede" || o.op === "allocate-ids" || (o.op === "add" && o.id === undefined)));
  const usedIds = new Set(allocates ? [...projectLocalIds(set, await loadEvidence(project.projectRoot)), ...added] : []);
  const contexts = new Map<string, PlanContext>();
  const contextOf = (path: string): PlanContext => contexts.get(path) ?? contexts.set(path, allocates ? { ...context, usedIds: new Set(usedIds) } : context).get(path)!;
  let plans: FilePlan[] = [];
  for (const change of request.documents) {
    const { path } = change;
    try {
      checkWritePath(project, path, "spec");
      const loaded = set.documents.find((d) => d.path === path);
      if (loaded && set.readOnlyPaths.has(path)) {
        const across = set.diagnostics.find((d) => d.path === path && d.code === "duplicate-document-id");
        skip(path, "not-writable", across && loaded.writable ? across.message : blockedMessage(loaded));
        continue;
      }
      const planned = planDocument(change, read(path), readEvidence, contextOf(path));
      if (planned.ok) {
        plans.push(planned.plan);
        for (const id of usedLocalIds(planned.plan.document)) usedIds.add(id);
      } else skip(path, planned.reason, planned.message);
    } catch (e) {
      if (!(e instanceof PathRejectedError)) throw e;
      skip(path, "path-rejected", e.message);
    }
  }

  // Leave files alone that Git could not restore (APP-04).
  if (repository && !options.allowDirty) {
    const states = await fileStates(repository, plans.filter((p) => p.markdownChanged).map((p) => p.path));
    const own = options.ownWritesAreClean ? ownWrites(project) : null;
    plans = plans.filter((p) => {
      const state = states.get(p.path);
      if (state === undefined || state === "clean" || (p.base === null && state === "untracked")) return true;
      // Nobody has touched it since this tool wrote it: what Git cannot restore, the run records can account for.
      if (own !== null && p.base !== null && sameAsOwn(own, p.path, p.base)) return true;
      const what = p.base === null ? "is deleted but the deletion is not committed" : state === "untracked" ? "is not committed to Git" : "has uncommitted changes";
      skip(p.path, "uncommitted-changes", `the file ${what}; commit it or pass --allow-dirty`);
      return false;
    });
  }

  // Refuse what would break the project as a whole, such as a second use of a document ID.
  for (;;) {
    const fresh = newErrors(set, plans);
    if (fresh.size === 0) break;
    for (const [path, errors] of fresh) skip(path, "new-errors", `the change would leave the project invalid: ${errors.map((d) => d.message).join("; ")}`);
    plans = plans.filter((p) => !fresh.has(p.path));
  }

  const drops = request.dropOrphanEvidence ? await orphanEvidence(project, set) : [];
  const diffOf = (files: readonly FilePlan[], alone: readonly EvidenceDrop[]): string =>
    [
      ...files.flatMap((p) => [
        p.markdownChanged ? unifiedDiff(p.path, p.base, p.next) : "",
        p.evidenceChanged ? unifiedDiff(p.evidenceFile, p.evidenceBase, p.evidenceNext) : "",
      ]),
      ...alone.map((d) => unifiedDiff(d.path, d.base, d.next)),
    ].join("");
  const filesOf = (files: readonly FilePlan[], alone: readonly EvidenceDrop[]): string[] => [
    ...files.flatMap((p) => [...(p.markdownChanged ? [p.path] : []), ...(p.evidenceChanged ? [p.evidenceFile] : [])]),
    ...alone.map((d) => d.path),
  ];
  const summary = (outcome: WriteSummary["outcome"], files: readonly FilePlan[], alone: readonly EvidenceDrop[], written = filesOf(files, alone)): WriteSummary => ({
    outcome: outcome !== "declined" && written.length === 0 ? "unchanged" : outcome,
    revision: context.commit,
    filesWritten: written,
    filesSkipped: skipped,
    rules: summarizeRules(files),
    evidenceRejected: options.evidenceRejected ?? [],
    evidenceRepaired: [...files.flatMap((p) => p.repairs), ...alone.map((d) => d.repair)],
    diff: diffOf(files, alone),
  });

  if (options.dryRun) return summary("dry-run", plans, drops);
  if (repository === null && !options.yes && filesOf(plans, drops).length > 0) {
    const agreed = options.confirm ? await options.confirm(diffOf(plans, drops)) : false;
    if (!agreed) return summary("declined", plans, drops);
  }

  if (options.beforeWrite && filesOf(plans, drops).length > 0) {
    const changed = plans.filter((p) => p.markdownChanged || p.evidenceChanged);
    options.beforeWrite(summary("written", plans, drops), changed.map((p) => ({ path: p.path, id: p.documentId })));
  }

  // Write. Every file is checked again against the bytes its plan came from.
  const done: FilePlan[] = [];
  const written: string[] = [];
  const observe = options.observe;
  for (const plan of plans) {
    try {
      const wrote = writeDocument(plan);
      if (wrote) done.push(wrote);
    } catch (e) {
      const rejected = e instanceof PathRejectedError;
      if (!rejected && (e as NodeJS.ErrnoException).code === undefined) throw e;
      skip(plan.path, rejected ? "path-rejected" : "write-failed", `could not write: ${(e as Error).message}`);
    }
  }
  const dropped = drops.filter((d) => {
    const result = replaceFile(project, d.path, "state", d.base, d.next, observe);
    if (result === "changed") skip(d.path, "changed-during-write", "the file changed while it was being written");
    else written.push(d.path);
    return result === "written";
  });
  if (options.recordOwnWrites) noteOwnWrites(project, done.filter((p) => p.markdownChanged).map((p) => ({ path: p.path, bytes: p.next, base: p.base })));
  return summary("written", done, dropped, written);

  /** Writes one document and its evidence and returns the plan carried out; null when it was skipped. */
  function writeDocument(first: FilePlan): FilePlan | null {
    const change = changes.get(first.path)!;
    let plan = first;
    for (let attempt = 1; plan.markdownChanged; attempt += 1) {
      if (replaceFile(project, plan.path, "spec", plan.base, plan.next, observe) === "written") {
        written.push(plan.path);
        break;
      }
      // Someone saved the file in the meantime: make the same edit to what they saved (APP-03).
      const again: PlanResult =
        attempt < MAX_ATTEMPTS
          ? planDocument(change, read(plan.path), readEvidence, contextOf(plan.path))
          : { ok: false, reason: "changed-during-write", message: "the file kept changing while it was being written" };
      if (!again.ok) {
        const reason = again.reason === "missing-file" ? "changed-during-write" : again.reason;
        skip(plan.path, reason, `the file changed while it was being written: ${again.message}`);
        return null;
      }
      plan = again.plan;
    }
    for (let attempt = 1; plan.evidenceChanged; attempt += 1) {
      const failed = (why: string): FilePlan => {
        skip(plan.evidenceFile, "write-failed", `${why}; run \`speckeeper check --fix\``);
        return { ...plan, evidenceChanged: false, repairs: [] };
      };
      try {
        if (replaceFile(project, plan.evidenceFile, "state", plan.evidenceBase, plan.evidenceNext, observe) === "written") {
          written.push(plan.evidenceFile);
          break;
        }
      } catch (e) {
        return failed(`the evidence could not be written: ${(e as Error).message}`);
      }
      const again = planDocument(change, plan.base, readEvidence, contextOf(plan.path));
      if (attempt >= MAX_ATTEMPTS || !again.ok || !sameBytes(again.plan.next, plan.next)) return failed("the evidence changed while it was being written");
      plan = again.plan;
    }
    return plan;
  }
}

/** Errors the planned documents would have, seen together with the rest of the project, that they do not have now. */
function newErrors(set: SpecSet, plans: readonly FilePlan[]): Map<string, Diagnostic[]> {
  const planned = new Map(plans.map((p) => [p.path, p]));
  const documents = [...set.documents.filter((d) => !planned.has(d.path)), ...plans.filter((p) => p.next !== null).map((p) => p.document)];
  const key = (d: Diagnostic): string => `${d.path}|${d.code}|${d.message.replace(/\bline \d+/g, "line N")}`;
  const known = new Set(set.diagnostics.map(key));
  const fresh = new Map<string, Diagnostic[]>();
  for (const d of buildSpecSet(documents).diagnostics) {
    if (d.severity !== "error" || known.has(key(d)) || !planned.get(d.path)?.markdownChanged) continue;
    fresh.set(d.path, [...(fresh.get(d.path) ?? []), d]);
  }
  return fresh;
}

/** Evidence whose document is gone. Rejections stay, because the document may be written again (DOC-11). */
async function orphanEvidence(project: SpecLocation, set: SpecSet): Promise<EvidenceDrop[]> {
  if (!everyDocumentRead(set)) return [];
  const drops: EvidenceDrop[] = [];
  for (const [documentId, parsed] of await loadEvidence(project.projectRoot)) {
    if (!parsed.ok || set.byId.has(documentId) || Object.keys(parsed.file.rules).length === 0) continue;
    const path = evidencePath(documentId);
    const base = readIfExists(checkWritePath(project, path, "state"));
    if (base === null) continue;
    // The document may be written again: the IDs its rules had stay spent (DOC-03).
    const rest = { ...parsed.file, rules: {}, spent: [...new Set([...(parsed.file.spent ?? []), ...Object.keys(parsed.file.rules)])] };
    drops.push({
      path,
      base,
      next: isEmptyEvidence(rest) ? null : Buffer.from(serializeEvidence(rest), "utf8"),
      repair: { documentId, ruleId: null, kind: "removed", message: `removed evidence for ${documentId}, which is no longer a document` },
    });
  }
  return drops;
}
