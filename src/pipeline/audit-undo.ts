/**
 * Undoing an audit (AUDIT-10). An audit usually follows an import nobody has
 * committed, so Git may not have the files as they were. Before its first
 * write an audit therefore copies every spec and evidence file it is about
 * to change into one file under `.speckeeper/local/`, together with what each
 * will hold afterwards. That file is replaced whole, so it is there complete
 * or not at all, and an audit that was killed half way can be undone too.
 *
 * Putting files back is refused as a whole when one holds anything the audit
 * did not write: somebody's work since then is worth more than the undo.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { activeRules, formatAddress, parseDocument } from "../documents/index.ts";
import type { SpecLocation } from "../documents/index.ts";
import { DigestSchema } from "../evidence/index.ts";
import { openRepository } from "../git/index.ts";
import { LOCAL_DIR } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { createRedactor } from "../redact/index.ts";
import { RunIdSchema, RunRecordSchema, emptyWrite, withRun } from "../runs/index.ts";
import type { Run, RunRecord, RunTrigger, TouchedRule } from "../runs/index.ts";
import { scrubber } from "../runs/scrub.ts";
import { saveRecord } from "../runs/store.ts";
import { acquireLock, readIfExists, replaceFile, unifiedDiff } from "../write/index.ts";
import type { ProjectLock, WriteObserver } from "../write/index.ts";
import { OWN_RULES_PATH, OWN_WRITES_PATH, ownRules, ownWrites } from "../write/own.ts";
import type { AuditFile } from "./audit-plan.ts";

export const AUDIT_UNDO_PATH = `${LOCAL_DIR}/audit-undo.json`;

const UndoFileSchema = z.strictObject({
  path: z.string(),
  area: z.enum(["spec", "state"]),
  /** The file as it was, in base64; null when it did not exist. */
  before: z.string().nullable(),
  /** Digest of what the audit left there; null when it deleted the file. */
  after: DigestSchema.nullable(),
  /** What it holds between the two writes of a group of documents. Only counts for an audit that was interrupted. */
  middle: DigestSchema.nullable(),
  /** What `own-writes.json` and `own-rules.json` said about the file, so that it counts as edited by a person, or not, as it did before. */
  own: z.string().nullable(),
  ownRules: z.unknown().nullable(),
});
const UndoCopySchema = z.strictObject({
  schema: z.literal(1),
  /** The run that made the changes. */
  run: RunIdSchema,
  time: z.iso.datetime(),
  /** `done`: every file holds `after`. Otherwise an audit or an undo was at work, and a file may be at any of its stages. */
  state: z.enum(["writing", "done", "undoing"]),
  files: z.array(UndoFileSchema),
});
type UndoFile = z.infer<typeof UndoFileSchema>;
export type UndoCopy = z.infer<typeof UndoCopySchema>;

const digest = (bytes: Uint8Array | null): string | null => (bytes === null ? null : `sha256:${createHash("sha256").update(bytes).digest("hex")}`);
const bytesOf = (file: UndoFile): Uint8Array | null => (file.before === null ? null : Buffer.from(file.before, "base64"));
const read = (location: SpecLocation, path: string): Uint8Array | null => readIfExists(join(location.projectRoot, path));
const sameBytes = (a: Uint8Array | null, b: Uint8Array | null): boolean => (a === null || b === null ? a === b : Buffer.compare(a, b) === 0);

/** Files as an audit is about to change them. Take it before the first write: it also notes who wrote them last. */
export function copyForUndo(location: SpecLocation, run: string, time: string, files: readonly AuditFile[]): UndoCopy {
  const [writes, rules] = [ownWrites(location), ownRules(location)];
  return {
    schema: 1, run, time, state: "writing",
    files: files.map((f) => ({
      path: f.path, area: f.area, before: f.base === null ? null : Buffer.from(f.base).toString("base64"), after: digest(f.next), middle: digest(f.middle),
      own: writes.get(f.path) ?? null, ownRules: rules.get(f.path) ?? null,
    })),
  };
}

/** Replaces the copy that is kept; null removes it. Returns the bytes it replaced, to put back when nothing came of the audit. */
export function saveUndoCopy(location: SpecLocation, copy: UndoCopy | Uint8Array | null): Uint8Array | null {
  const base = read(location, AUDIT_UNDO_PATH);
  const next = copy === null || copy instanceof Uint8Array ? copy : Buffer.from(JSON.stringify(copy) + "\n", "utf8");
  if (!sameBytes(base, next) && replaceFile(location, AUDIT_UNDO_PATH, "state", base, next) === "changed") throw new Error(`${AUDIT_UNDO_PATH} was changed by something else`);
  return base;
}

/** The copy that is kept; null when there is none, or none that can be read. */
export function loadUndoCopy(location: SpecLocation): UndoCopy | null {
  const bytes = read(location, AUDIT_UNDO_PATH);
  if (bytes === null) return null;
  try {
    return UndoCopySchema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch {
    return null;
  }
}

/** Files that hold something neither the audit nor the undo put there. */
function changedSince(location: SpecLocation, copy: UndoCopy): string[] {
  return copy.files.flatMap((f) => {
    const now = digest(read(location, f.path));
    const known = copy.state === "done" ? [f.after] : copy.state === "writing" ? [f.after, f.middle, digest(bytesOf(f))] : [f.after, digest(bytesOf(f))];
    return known.includes(now) ? [] : [f.path];
  });
}

/**
 * Puts files back as the copy has them. A file that changes under its hands
 * is left alone and returned.
 */
export function restoreFiles(location: SpecLocation, copy: UndoCopy, paths: ReadonlySet<string>, observe?: WriteObserver): { readonly restored: string[]; readonly left: string[] } {
  const restored: string[] = [];
  const left: string[] = [];
  const settled: UndoFile[] = [];
  for (const f of copy.files) {
    if (!paths.has(f.path)) continue;
    const now = read(location, f.path);
    const before = bytesOf(f);
    if (!sameBytes(now, before)) {
      if (![f.after, f.middle].includes(digest(now)) || replaceFile(location, f.path, f.area, now, before, observe) === "changed") {
        left.push(f.path);
        continue;
      }
      restored.push(f.path);
    }
    settled.push(f);
  }
  restoreOwn(location, settled.filter((f) => f.area === "spec"));
  return { restored, left };
}

/** Who wrote a file last goes back with the file. Not known is safe, so a failure here is no failure of the undo. */
function restoreOwn(location: SpecLocation, files: readonly UndoFile[]): void {
  const put = (path: string, valueOf: (f: UndoFile) => unknown): void => {
    try {
      const base = read(location, path);
      const all = new Map(Object.entries(base === null ? {} : (JSON.parse(Buffer.from(base).toString("utf8")) as Record<string, unknown>)));
      for (const f of files) {
        const value = valueOf(f);
        if (value === null) all.delete(f.path);
        else all.set(f.path, value);
      }
      const next = JSON.stringify(Object.fromEntries([...all].sort(([a], [b]) => (a < b ? -1 : 1))), null, 2) + "\n";
      replaceFile(location, path, "state", base, Buffer.from(next, "utf8"));
    } catch {
      // The file then counts as edited by a person, or its rules as not accounted for.
    }
  };
  if (files.length === 0) return;
  put(OWN_WRITES_PATH, (f) => f.own);
  put(OWN_RULES_PATH, (f) => f.ownRules);
}

/**
 * Adds to the record of a run that has ended what `Run` has no method for.
 * Call it while the project's lock is still held, so that whoever waits for
 * the lock reads the record complete.
 */
export function completeRecord(project: Pick<Project, "projectRoot" | "specRoot" | "redact">, run: Run, patch: Partial<Pick<RunRecord, "audit" | "write" | "touched" | "diff" | "pendingWrite">>, env?: NodeJS.ProcessEnv): RunRecord {
  if (!run.finished) throw new Error("the run has not ended");
  const { diff, ...rest } = patch;
  const record = RunRecordSchema.parse({ ...run.record, ...scrubber(project.projectRoot, createRedactor(project.redact, env).text).deep(rest), ...(diff === undefined ? {} : { diff }) });
  saveRecord(project, record);
  return record;
}

export interface UndoAuditOptions {
  /** Without Git, put the files back without asking. */
  readonly yes?: boolean | undefined;
  /** Show what would be put back and write nothing. */
  readonly dryRun?: boolean | undefined;
  /** A lock already held, which stays held. */
  readonly lock?: ProjectLock | undefined;
  readonly trigger?: RunTrigger | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
  readonly observe?: WriteObserver | undefined;
}

export interface UndoAuditHooks {
  /** Without Git a write has to be confirmed, as for every command (APP-04). */
  readonly confirmWrite?: (diff: string) => Promise<boolean>;
}

/**
 * - `undone`: every file is as it was before the audit.
 * - `nothing-to-undo`: no copy is kept: no audit wrote anything, it was undone already, or the copy was purged.
 * - `refused`: a file has changed since; `changed` names each. Nothing was written.
 */
export type UndoOutcome = "undone" | "dry-run" | "nothing-to-undo" | "refused" | "declined" | "failed";
export interface UndoAuditReport {
  readonly command: "audit";
  readonly undo: true;
  readonly ok: boolean;
  readonly outcome: UndoOutcome;
  readonly reason: string | null;
  /** The recorded run of the undo; null when there was none, because nothing could be put back. */
  readonly runId: string | null;
  /** The audit that was undone, or would be. */
  readonly undoneRunId: string | null;
  /** Put back or, in a dry run, to be put back. */
  readonly filesRestored: readonly string[];
  /** Created by the audit and deleted now. */
  readonly filesDeleted: readonly string[];
  /** Files that stand in the way. */
  readonly changed: readonly string[];
  readonly diff: string;
}

/** The audit `undoAudit` would undo now, and the files that would make it refuse; null when there is nothing to undo. Reads only. */
export function undoableAudit(project: SpecLocation): { readonly runId: string; readonly time: string; readonly changed: readonly string[] } | null {
  const copy = loadUndoCopy(project);
  return copy === null ? null : { runId: copy.run, time: copy.time, changed: changedSince(project, copy) };
}

/** What putting a document back does to its rules, for the history of each. */
function touchedBy(path: string, now: Uint8Array | null, then: Uint8Array | null): TouchedRule[] {
  const rules = (bytes: Uint8Array | null): Map<string, string> => {
    const doc = bytes === null ? null : parseDocument(bytes, path);
    return new Map((doc === null || doc.id === null ? [] : activeRules(doc)).flatMap((r): [string, string][] => (r.id === null ? [] : [[formatAddress(doc!.id!, r.id), r.text]])));
  };
  const [a, b] = [rules(now), rules(then)];
  const each = (addresses: readonly string[], change: TouchedRule["change"]): TouchedRule[] => addresses.map((address) => ({ address, change, other: null }));
  return [...each([...a.keys()].filter((k) => !b.has(k)), "removed"), ...each([...b.keys()].filter((k) => !a.has(k)), "added"), ...each([...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k)), "rewritten")];
}

/**
 * Puts back every spec and evidence file as it was before the last audit that
 * wrote anything, as one recorded run, once. All or nothing: refused when a
 * file has changed since. Throws `LockHeldError` when another command is writing.
 */
export async function undoAudit(project: Project, options: UndoAuditOptions = {}, hooks: UndoAuditHooks = {}): Promise<UndoAuditReport> {
  const report = (outcome: UndoOutcome, reason: string | null, more: Partial<UndoAuditReport> = {}): UndoAuditReport => ({
    command: "audit", undo: true, ok: outcome === "undone" || outcome === "dry-run", outcome, reason, runId: null, undoneRunId: null, filesRestored: [], filesDeleted: [], changed: [], diff: "", ...more,
  });
  const lock = options.lock ?? acquireLock(project, "audit");
  try {
    const copy = loadUndoCopy(project);
    if (copy === null) {
      const damaged = existsSync(join(project.projectRoot, AUDIT_UNDO_PATH));
      return report("nothing-to-undo", damaged ? `the copy in ${AUDIT_UNDO_PATH} cannot be read` : "there is nothing to undo: no audit has changed anything since the last undo, or its copy was purged");
    }
    const undoneRunId = copy.run;
    const changed = changedSince(project, copy);
    if (changed.length > 0) return report("refused", `${changed.join(", ")} ${changed.length === 1 ? "has" : "have"} changed since the audit, so nothing was put back`, { undoneRunId, changed });

    const differing = copy.files.filter((f) => !sameBytes(read(project, f.path), bytesOf(f)));
    const diff = differing.map((f) => unifiedDiff(f.path, read(project, f.path), bytesOf(f))).join("");
    const filesRestored = differing.filter((f) => f.before !== null).map((f) => f.path);
    const filesDeleted = differing.filter((f) => f.before === null).map((f) => f.path);
    const found = { undoneRunId, filesRestored, filesDeleted, diff };
    if (options.dryRun) return report("dry-run", "dry run: nothing was written", found);
    if (!options.yes && (await openRepository(project.projectRoot)) === null && !(hooks.confirmWrite ? await hooks.confirmWrite(diff) : false)) {
      return report("declined", "the change was not confirmed: this folder is not in a Git repository, so it needs --yes", { undoneRunId });
    }
    const touched = differing.filter((f) => f.area === "spec").flatMap((f) => touchedBy(f.path, read(project, f.path), bytesOf(f)));

    let finished: Run | undefined;
    const failure = await withRun(project, { command: "audit", args: ["--undo"], trigger: options.trigger, lock, redact: createRedactor(project.redact, options.env).text, now: options.now }, async (run) => {
      finished = run;
      run.step("Putting the files back");
      saveUndoCopy(project, { ...copy, state: "undoing" });
      const { left } = restoreFiles(project, copy, new Set(copy.files.map((f) => f.path)), options.observe);
      if (left.length > 0) {
        for (const path of left) run.error("the file changed while it was being put back, so it was left as it is", path);
        return `${left.join(", ")} changed while the files were being put back`;
      }
      saveUndoCopy(project, null);
      run.finish("succeeded", `put back the files as they were before audit ${undoneRunId}`);
      return null;
    });
    if (failure !== null) return report("failed", failure, { undoneRunId, runId: finished!.id });
    completeRecord(project, finished!, { write: { ...emptyWrite(), filesWritten: differing.map((f) => f.path) }, touched, diff }, options.env);
    return report("undone", null, { ...found, runId: finished!.id });
  } finally {
    if (!options.lock) lock.release();
  }
}
