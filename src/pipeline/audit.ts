/**
 * `speckeeper audit` as a function (AUDIT-01 to AUDIT-13): a model reads the
 * whole specification at once and says what is wrong with it, `planAudit`
 * decides what of that holds, and the rest is written without asking about
 * each correction.
 *
 * Documents that change together are written together: each group is checked
 * against the files as they were read, and when one of its files cannot be
 * written the others are put back from the copy that was made for undo
 * (AUDIT-09, AUDIT-10).
 */
import { join } from "node:path";
import { decisionsOf, defaultDecisionsId } from "../authoring/decisions.ts";
import { activeRules, loadSpecSet } from "../documents/index.ts";
import type { SpecSet } from "../documents/index.ts";
import { evidencePath, loadEvidence, readCitedLines } from "../evidence/index.ts";
import type { EvidenceMap, SourceReference } from "../evidence/index.ts";
import { UNKNOWN_REVISION, fileStates, headCommit, openRepository } from "../git/index.ts";
import { ModelError, blockedPaths, openModel, outboundItem, sendInRun } from "../model/index.ts";
import type { Model, OutboundItem, PreparedRequest } from "../model/index.ts";
import { auditRequest, renderAudited } from "../model/audit.ts";
import type { AuditInput, AuditResponse, AuditedDocument, AuditedRule, ProposedCorrection } from "../model/audit.ts";
import { DEFAULT_EXCLUDE } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { documentPathFor, readWorkingTree } from "../requirements/index.ts";
import { RunCancelledError, withRun } from "../runs/index.ts";
import type { AuditRecord, OutboundPreview, Run, RunRecord, RunTrigger, RunUsage } from "../runs/index.ts";
import { PathRejectedError, acquireLock, checkWritePath, readIfExists, sameAsOwn, ownWrites, unifiedDiff } from "../write/index.ts";
import type { ProjectLock, WriteObserver } from "../write/index.ts";
import { auditDocs, intentOf, planAudit } from "./audit-plan.ts";
import type { AuditDoc, AuditGroup, AuditPlanned, AuditRule, AuditSpec } from "./audit-plan.ts";
import { completeRecord, copyForUndo, loadUndoCopy, restoreFiles, saveUndoCopy, undoableAudit } from "./audit-undo.ts";
import type { UndoCopy } from "./audit-undo.ts";
import { OFFLINE_REASON, isCancel, wordingChanges, writeModel } from "./document.ts";
import { pointerInForce } from "../context/index.ts";
import { citesInMaterial, verifyDomain } from "../model/domain.ts";
import type { DomainResponse } from "../model/schema.ts";

/**
 * What one request may hold of the specification, in UTF-8 bytes: about
 * 180,000 tokens at the estimate's 2.25 bytes a token, which counts prose too
 * high. Much more than a request for documenting holds, because an audit is
 * worth most when nothing is split (AUDIT-12).
 */
export const AUDIT_BUDGET_BYTES = 400_000;
/** Lines sent for a source that has no quote on record. */
const MAX_UNQUOTED_LINES = 40;

export interface AuditOptions {
  readonly yes?: boolean | undefined;
  /** Ask the model and show every correction with the diff, but write nothing. */
  readonly dryRun?: boolean | undefined;
  readonly offline?: boolean | undefined;
  /** Default: the model project.toml names. */
  readonly model?: string | undefined;
  /** Also write to files a person has changed and not committed. */
  readonly allowDirty?: boolean | undefined;
  readonly budgetBytes?: number | undefined;
  readonly args?: readonly string[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => Date) | undefined;
  /**
   * A run that is under way, such as an import whose last step this is. The
   * audit then works under its lock and leaves ending it to the caller, who
   * calls `completeAudit` after `run.finish()` and before it lets go of the
   * lock. Give such a run a lock of your own, or finishing it releases it.
   */
  readonly run?: Run | undefined;
  readonly observe?: WriteObserver | undefined;
}

export interface AuditPlan {
  /** IDs of the documents read. */
  readonly documents: readonly string[];
  readonly rules: number;
  readonly requests: number;
}

export interface AuditHooks {
  /** Decides whether the previewed material may be sent. Not called with `yes` or `offline`; without it nothing is sent. `{ pause }` ends the run as paused with that reason. */
  readonly approve?: (request: { readonly runId: string; readonly plan: AuditPlan; readonly preview: OutboundPreview; readonly signal: AbortSignal }) => Promise<boolean | { readonly pause: string }>;
  readonly progress?: (event: { readonly type: "started"; readonly runId: string; readonly notices: readonly string[] } | { readonly type: "plan"; readonly plan: AuditPlan; readonly preview: OutboundPreview }) => void;
  /** Without Git a write has to be confirmed, as for every command (APP-04). Asked once, with the whole diff. */
  readonly confirmWrite?: (diff: string) => Promise<boolean>;
}

/**
 * - `corrected`: at least one correction was written.
 * - `unchanged`: the audit was carried out and nothing was written; the reason says why.
 * - `empty`: there is no rule to audit, so nothing was run.
 */
export type AuditOutcome = "corrected" | "unchanged" | "empty" | "dry-run" | "declined" | "offline" | "paused" | "not-analyzed" | "failed" | "cancelled";
export interface AuditReport {
  readonly command: "audit";
  readonly ok: boolean;
  readonly outcome: AuditOutcome;
  readonly reason: string | null;
  /** Null when there was nothing to audit. */
  readonly runId: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  /** Null when nothing was sent. */
  readonly usage: RunUsage | null;
  readonly plan: AuditPlan | null;
  readonly preview: OutboundPreview | null;
  /** As recorded with the run; null when no answer was received. */
  readonly audit: AuditRecord | null;
  readonly filesWritten: readonly string[];
  /** What was written or, in a dry run, would be. */
  readonly diff: string;
  readonly errors: readonly { readonly message: string; readonly subject: string | null }[];
}

// ---------------------------------------------------------------------------
// Reading the specification
// ---------------------------------------------------------------------------

const same = (a: Uint8Array | null, b: Uint8Array | null): boolean => (a === null || b === null ? a === b : Buffer.compare(a, b) === 0);
const citeKey = (s: Pick<SourceReference, "path" | "lines">, commit: string): string => JSON.stringify([commit, s.path, s.lines]);

interface Loaded {
  readonly set: SpecSet;
  readonly docs: readonly AuditDoc[];
  readonly evidence: EvidenceMap;
  readonly rules: ReadonlyMap<string, AuditRule>;
  /** Every spec and evidence file as it was read. */
  readonly bytes: ReadonlyMap<string, Uint8Array | null>;
  readonly cited: ReadonlyMap<string, string>;
  /** Cited files that may not be sent (PRV-01). */
  readonly withheld: ReadonlySet<string>;
}

async function load(project: Project, exclude: readonly string[]): Promise<Loaded> {
  const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
  const docs = auditDocs(set, evidence);
  const rules = docs.flatMap((d) => d.rules);
  const references = [...new Map(rules.flatMap((r) => (r.entry?.sources ?? []).map((s) => [citeKey(s, r.entry!.commit), { ...s, commit: r.entry!.commit }] as const))).entries()];
  const lines = await readCitedLines({ projectRoot: project.projectRoot, exclude }, references.map(([, r]) => r));
  const bytes = new Map<string, Uint8Array | null>(set.documents.map((d) => [d.path, d.bytes]));
  for (const id of new Set([...set.byId.keys(), ...evidence.keys()])) bytes.set(evidencePath(id), readIfExists(join(project.projectRoot, evidencePath(id))));
  return {
    set, docs, evidence, bytes,
    rules: new Map(rules.map((r) => [r.address, r])),
    cited: new Map(references.flatMap(([key], i) => (lines[i] ? [[key, lines[i].text] as const] : []))),
    withheld: new Set((await blockedPaths({ projectRoot: project.projectRoot, exclude }, [...new Set(references.map(([, r]) => r.path))])).keys()),
  };
}

function auditedRule(rule: AuditRule, loaded: Loaded): AuditedRule {
  return {
    address: rule.address,
    label: rule.standing === "worded" ? "observed, worded by a person" : rule.standing,
    text: rule.item.text,
    examples: rule.examples,
    cites: (rule.entry?.sources ?? []).map((s) => {
      const unquoted = loaded.cited.get(citeKey(s, rule.entry!.commit))?.split("\n");
      const text = s.quote ?? (unquoted && (unquoted.length > MAX_UNQUOTED_LINES ? [...unquoted.slice(0, MAX_UNQUOTED_LINES), "(more lines follow)"] : unquoted).join("\n"));
      return { path: s.path, lines: s.lines, quote: loaded.withheld.has(s.path) ? null : (text ?? null) };
    }),
  };
}

const audited = (doc: AuditDoc, loaded: Loaded): AuditedDocument => {
  const meta = doc.document.meta!;
  return { id: doc.id, kind: meta.kind, title: meta.title, intent: intentOf(doc.document), paths: meta.paths ?? [], rules: doc.rules.map((r) => auditedRule(r, loaded)) };
};

// ---------------------------------------------------------------------------
// Parts (AUDIT-12)
// ---------------------------------------------------------------------------

const rendered = (d: AuditedDocument): string => renderAudited(d, (name, attributes, content) => `<${name}-${"0".repeat(24)}${Object.entries(attributes).map(([k, v]) => ` ${k}="${v}"`).join("")}>\n${content}\n</${name}-${"0".repeat(24)}>`);
const sizeOf = (d: AuditedDocument): number => Buffer.byteLength(rendered(d));
const wordsOf = (d: AuditedDocument): Set<string> => new Set([d.title, d.intent, ...d.rules.map((r) => r.text)].join(" ").toLowerCase().match(/[\p{L}\p{N}_]{4,}/gu) ?? []);
const folderOf = (path: string): string => path.replace(/[*?[{].*$/, "").replace(/\/[^/]*$/, "");

/** How likely two documents are to say the same things: by their code, their namespace and their words. */
function relation(a: AuditedDocument, b: AuditedDocument, words: ReadonlyMap<AuditedDocument, ReadonlySet<string>>): number {
  const shares = <T>(x: ReadonlySet<T>, y: ReadonlySet<T>): number => (x.size === 0 || y.size === 0 ? 0 : [...x].filter((v) => y.has(v)).length / Math.min(x.size, y.size));
  const folders = (d: AuditedDocument): Set<string> => new Set([...d.paths, ...d.rules.flatMap((r) => r.cites.map((c) => c.path))].map(folderOf));
  const space = (d: AuditedDocument): Set<string> => new Set(d.id.split(".").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join(".")));
  return 2 * shares(folders(a), folders(b)) + shares(space(a), space(b)) + 3 * shares(words.get(a)!, words.get(b)!);
}

/**
 * Splits documents into as few parts as fit the budget, related ones
 * together. A document that is too large by itself is split between its rules.
 */
export function splitForAudit(documents: readonly AuditedDocument[], budget: number): AuditedDocument[][] {
  if (documents.reduce((sum, d) => sum + sizeOf(d), 0) <= budget) return [[...documents]];
  const pieces = documents.flatMap((d): AuditedDocument[] => {
    if (sizeOf(d) <= budget) return [d];
    const out: AuditedDocument[] = [];
    let rules: AuditedRule[] = [];
    for (const r of d.rules) {
      if (rules.length > 0 && sizeOf({ ...d, rules: [...rules, r] }) > budget) {
        out.push({ ...d, rules });
        rules = [];
      }
      rules.push(r);
    }
    return [...out, { ...d, rules }];
  });
  const words = new Map(pieces.map((d) => [d, wordsOf(d)]));
  const sizes = new Map(pieces.map((d) => [d, sizeOf(d)]));
  const left = new Set(pieces);
  const parts: AuditedDocument[][] = [];
  while (left.size > 0) {
    const part = [[...left].sort((a, b) => sizes.get(b)! - sizes.get(a)!)[0]!];
    left.delete(part[0]!);
    let room = budget - sizes.get(part[0]!)!;
    // How close each document left is to the nearest one in the part.
    const close = new Map([...left].map((d) => [d, relation(d, part[0]!, words)]));
    for (;;) {
      const next = [...left].filter((d) => sizes.get(d)! <= room).sort((a, b) => close.get(b)! - close.get(a)!)[0];
      if (!next) break;
      part.push(next);
      left.delete(next);
      room -= sizes.get(next)!;
      for (const d of left) close.set(d, Math.max(close.get(d)!, relation(d, next, words)));
    }
    const order = new Map(pieces.map((d, i) => [d, i]));
    parts.push(part.sort((a, b) => order.get(a)! - order.get(b)!));
  }
  return parts;
}

/** What a part sends, for the preview: each document, and each file whose cited lines go along (PRV-02). */
function itemsOf(part: readonly AuditedDocument[], loaded: Loaded, model: Model): OutboundItem[] {
  const cited = new Map<string, Set<string>>();
  for (const d of part) for (const r of d.rules) for (const c of r.cites) if (c.quote !== null) cited.set(c.path, (cited.get(c.path) ?? new Set()).add(c.quote));
  const path = new Map(loaded.docs.map((d) => [d.id, d.path]));
  return [
    ...part.map((d) => outboundItem({ path: path.get(d.id)!, kind: "file", text: rendered({ ...d, rules: d.rules.map((r) => ({ ...r, cites: [] })) }) }, model.redactor)),
    ...[...cited].map(([file, quotes]) => outboundItem({ path: file, kind: "hunk", text: [...quotes].join("\n") }, model.redactor)),
  ];
}

/** Answers of several parts as one. A part that names a rule it was not shown speaks of something it has not read. */
function joinAnswers(answers: readonly { readonly response: AuditResponse; readonly part: readonly AuditedDocument[] }[], loaded: Loaded): { answer: AuditResponse; unread: AuditRecord["dropped"] } {
  const unread: AuditRecord["dropped"] = [];
  const corrections = answers.flatMap(({ response, part }) => {
    const shown = new Set(part.flatMap((d) => d.rules.map((r) => r.address)));
    return response.corrections.filter((c: ProposedCorrection) => {
      const named = c.kind === "move" || c.kind === "remove" ? [c.rule] : c.kind === "correct" ? [c.rule, c.contradicts] : c.kind === "combine" ? [] : c.rules;
      const outside = named.filter((a) => loaded.rules.has(a) && !shown.has(a));
      if (outside.length > 0) unread.push({ kind: c.kind, addresses: [...new Set(named)], reason: c.reason, why: `${outside.join(", ")} was not in the part of the specification this came from` });
      return outside.length === 0;
    });
  });
  // What the parts say about the domain model is one proposal: every entry is checked on its own afterwards (ONT-01).
  const models = answers.flatMap((a) => (a.response.model ? [a.response.model] : []));
  const model: DomainResponse | undefined = models.length === 0 ? undefined : { concepts: models.flatMap((m) => m.concepts), actors: models.flatMap((m) => m.actors), transitions: models.flatMap((m) => m.transitions) };
  return { answer: { documents: answers.flatMap((a) => a.response.documents), corrections, ...(model ? { model } : {}) }, unread };
}

// ---------------------------------------------------------------------------
// The specification for the planner
// ---------------------------------------------------------------------------

/** Gathers what the planner may know, once the answer is there: which files can be written is a matter of now, not of when they were read. */
async function specFor(project: Project, exclude: readonly string[], loaded: Loaded, answer: AuditResponse, model: string, time: string, allowDirty: boolean): Promise<AuditSpec> {
  const { set, evidence } = loaded;
  const repository = await openRepository(project.projectRoot);
  const commit = await headCommit(repository);
  const created = [...new Set([...answer.documents.map((d) => d.id), decisionsOf(set).document ?? defaultDecisionsId(set)])].filter((id) => !set.byId.has(id));
  const paths = [...set.documents.map((d) => d.path), ...created.map((id) => documentPathFor(project.specRoot, id))];
  const states = repository ? await fileStates(repository, paths) : new Map<string, string>();
  const own = ownWrites(project);
  const bytes = new Map(loaded.bytes);
  const now = (path: string): Uint8Array | null => readIfExists(join(project.projectRoot, path));
  const idAt = new Map([...set.documents.map((d) => [d.path, d.id] as const), ...created.map((id) => [documentPathFor(project.specRoot, id), id] as const)]);
  const why = (path: string): string | null => {
    const id = idAt.get(path) ?? null;
    try {
      checkWritePath(project, path, "spec");
      if (id !== null) checkWritePath(project, evidencePath(id), "state");
    } catch (e) {
      if (e instanceof PathRejectedError) return e.message;
      throw e;
    }
    const document = set.documents.find((d) => d.path === path);
    if (document && set.readOnlyPaths.has(path)) return "the document has errors and cannot be written to; run `speckeeper check`";
    if (id !== null && evidence.get(id)?.ok === false) return `${evidencePath(id)} cannot be read; run \`speckeeper check\``;
    if (!bytes.has(path)) bytes.set(path, now(path));
    if (id !== null && !bytes.has(evidencePath(id))) bytes.set(evidencePath(id), now(evidencePath(id)));
    if (!same(now(path), bytes.get(path)!) || (id !== null && !same(now(evidencePath(id)), bytes.get(evidencePath(id))!))) return "the file changed while the model was asked";
    const state = states.get(path) ?? "clean";
    if (repository === null || allowDirty || state === "clean" || (!document && state === "untracked")) return null;
    if (document && sameAsOwn(own, path, document.bytes)) return null;
    return `the file ${!document ? "is deleted but the deletion is not committed" : state === "untracked" ? "is not committed to Git" : "has uncommitted changes"}; commit it or pass --allow-dirty`;
  };
  const blocked = new Map(paths.map((path) => [path, why(path)]));

  const citedFiles = [...new Set([...loaded.rules.values()].flatMap((r) => (r.entry?.sources ?? []).map((s) => s.path)))];
  const readSource = await readWorkingTree({ projectRoot: project.projectRoot, exclude }, citedFiles);
  const sources = repository ? await fileStates(repository, citedFiles) : null;
  return {
    specRoot: project.specRoot, set, evidence, docs: loaded.docs, rules: loaded.rules,
    byId: new Map(loaded.docs.map((d) => [d.id, d])),
    file: (path) => {
      if (!bytes.has(path)) bytes.set(path, now(path));
      return bytes.get(path)!;
    },
    blocked: (path) => blocked.get(path) ?? null,
    citedText: (source, at) => loaded.cited.get(citeKey(source, at)) ?? null,
    readSource,
    commitOf: (files) => (sources !== null && files.every((f) => (sources.get(f) ?? "clean") === "clean") ? commit : UNKNOWN_REVISION),
    commit, time, model,
  };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** Takes out of a list, a text or a record what was added to it between two moments. Run records only ever grow. */
function without<T>(total: T, before: T, after: T): T {
  if (typeof total === "string") return (total.slice(0, (before as string).length) + total.slice((after as string).length)) as T;
  if (Array.isArray(total)) return [...total.slice(0, (before as unknown[]).length), ...total.slice((after as unknown[]).length)] as T;
  const [b, a] = [before as Record<string, unknown>, after as Record<string, unknown>];
  // What was skipped was skipped, whatever became of the rest.
  return Object.fromEntries(Object.entries(total as object).map(([key, value]) => [key, key === "filesSkipped" || a[key] === undefined ? value : without(value, b[key] ?? [], a[key])])) as T;
}

type Written = Pick<RunRecord, "write" | "touched" | "diff">;
const writtenBy = ({ write, touched, diff }: RunRecord): Written => ({ write, touched, diff });
/** What each run still has to say about its audit, which `Run` has no method for. */
const unrecorded = new WeakMap<Run, { audit: AuditRecord; undone: { before: Written; after: Written }[] }>();

/**
 * Records with a finished run what its audit found and did. For a caller
 * that gave `auditSpec` a run of its own; call it while the lock is held.
 * Returns the record as saved, unchanged when the run had no audit.
 */
export function completeAudit(project: Pick<Project, "projectRoot" | "specRoot" | "redact">, run: Run, env?: NodeJS.ProcessEnv): RunRecord {
  const left = unrecorded.get(run);
  if (!left) return run.record;
  // A group that was put back was not written, though the run saw it being written.
  const written = left.undone.reduceRight((total, { before, after }) => without(total, before, after), writtenBy(run.record));
  return completeRecord(project, run, { audit: left.audit, ...(left.undone.length > 0 ? { ...written, pendingWrite: null } : {}) }, env);
}

interface Outcome {
  readonly done: AuditGroup[];
  readonly dropped: AuditRecord["dropped"];
  /** Set when a person asked to stop between two groups. */
  readonly stopped: unknown;
  readonly undone: { before: Written; after: Written }[];
  /** A copy for undo was kept. */
  readonly undo: boolean;
}

/** Writes each group whole or not at all. The files as they were are saved before the first write (AUDIT-10). */
async function writeGroups(project: Project, run: Run, groups: readonly AuditGroup[], time: string, options: AuditOptions): Promise<Outcome> {
  const done: AuditGroup[] = [];
  const dropped: AuditRecord["dropped"] = [];
  const undone: Outcome["undone"] = [];
  let stopped: unknown = null;
  const copy = copyForUndo(project, run.id, time, groups.flatMap((g) => g.files));
  run.throwIfCancelled();
  const previous = saveUndoCopy(project, copy);
  const onDisk = (path: string): Uint8Array | null => readIfExists(join(project.projectRoot, path));

  for (const group of groups) {
    if (stopped !== null) {
      dropped.push(...group.asDropped("the audit was stopped before it was written"));
      continue;
    }
    const changed = group.files.filter((f) => !same(onDisk(f.path), f.base)).map((f) => f.path);
    if (changed.length > 0) {
      dropped.push(...group.asDropped(`${changed.join(", ")} changed while the audit was at work`));
      continue;
    }
    const before = writtenBy(run.record);
    let why: string | null = null;
    try {
      for (const documents of [group.changes, group.deletions]) {
        if (documents.length === 0) continue;
        // The planner has checked who decided on each rule, more strictly than the write path does for a tool, which may not remove rules or delete documents.
        const summary = await run.apply({ documents }, { actor: "person", yes: true, allowDirty: options.allowDirty === true, ownWritesAreClean: true, ...(options.observe ? { observe: options.observe } : {}) });
        const [skipped] = summary.filesSkipped;
        const rule = summary.rules.skipped[0];
        if (skipped) why = `${skipped.path}: ${skipped.message}`;
        else if (rule) why = rule.message;
        if (why !== null) break;
      }
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
      stopped = e;
    }
    if (why === null) {
      done.push(group);
      continue;
    }
    const { left } = restoreFiles(project, copy, new Set(group.files.map((f) => f.path)));
    if (left.length > 0) {
      // Somebody's edit is in them now. The copy stays as it is, so that nothing of it is lost.
      run.error(`these files changed while an audit's correction was being taken back, so they were left as they are: ${left.join(", ")}`);
      done.push(group);
      continue;
    }
    undone.push({ before, after: writtenBy(run.record) });
    run.documents(...group.files.filter((f) => f.area === "spec").map((f) => ({ path: f.path, state: "skipped" as const, message: "put back as it was, because a document that changes with it could not be written" })));
    dropped.push(...group.asDropped(`not written, because ${why}`));
  }

  if (done.length === 0) saveUndoCopy(project, previous);
  else {
    const kept = new Set(done.flatMap((g) => g.files.map((f) => f.path)));
    saveUndoCopy(project, { ...copy, state: "done", files: copy.files.filter((f) => kept.has(f.path)) } satisfies UndoCopy);
  }
  return { done, dropped, stopped, undone, undo: done.length > 0 };
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

/** One preview for a run that sends twice: what an import sent, and what its audit is about to. */
function joinPreviews(first: OutboundPreview | null, second: OutboundPreview): OutboundPreview {
  if (first === null) return second;
  const add = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);
  return { items: [...first.items, ...second.items], estimatedTokens: add(first.estimatedTokens, second.estimatedTokens), estimatedCostUsd: add(first.estimatedCostUsd, second.estimatedCostUsd), approval: second.approval };
}

const sizeOfSpec = (set: SpecSet): { documents: number; rules: number } => ({ documents: set.documents.length, rules: set.documents.reduce((n, d) => n + activeRules(d).length, 0) });

/**
 * Throws when an audit or an undo was killed while it wrote. Its copy is then
 * the only place that has the files whole, and another audit would replace
 * it. Call it with the lock held: without, the copy of an audit that is at
 * work right now looks the same.
 */
export function refuseInterrupted(project: Project): void {
  if ((loadUndoCopy(project)?.state ?? "done") === "done") return;
  const { changed } = undoableAudit(project)!;
  const what = "an earlier audit, or its undo, was interrupted while it was writing";
  if (changed.length === 0) throw new Error(`${what}; run \`speckeeper audit --undo\` first, which puts the files back as they were`);
  throw new Error(`${what}, and ${changed.join(", ")} ${changed.length === 1 ? "has" : "have"} changed since; take those changes out and run \`speckeeper audit --undo\`, or give up the copy it kept with \`speckeeper purge\``);
}

/**
 * Audits the specification, as one recorded run. Resolves with a report
 * whatever the outcome; with no rule to audit there is no run at all. Throws
 * `LockHeldError` when another command is writing, and an `Error` when an
 * earlier audit was killed while it was writing and has to be undone first.
 */
export async function auditSpec(project: Project, options: AuditOptions = {}, hooks: AuditHooks = {}): Promise<AuditReport> {
  const model = openModel(project, { model: options.model, offline: options.offline, env: options.env });
  const exclude = project.configured ? project.exclude : DEFAULT_EXCLUDE;
  if (options.run) refuseInterrupted(project);
  if (sizeOfSpec(await loadSpecSet(project)).rules === 0) {
    return { command: "audit", ok: true, outcome: "empty", reason: "the specification has no rules to audit", runId: null, provider: null, model: null, usage: null, plan: null, preview: null, audit: null, filesWritten: [], diff: "", errors: [] };
  }

  let plan: AuditPlan | null = null;
  let preview: OutboundPreview | null = null;
  let audit: AuditRecord | null = null;
  let diff = "";
  let written: string[] = [];
  let ended: { outcome: AuditOutcome; reason: string | null } = { outcome: "failed", reason: null };
  /** While files are written the time stands still, so that they come out as planned, byte for byte. */
  let frozen: Date | null = null;
  const clock = (): Date => frozen ?? options.now?.() ?? new Date();

  const work = async (run: Run): Promise<void> => {
    const end = (outcome: AuditOutcome, reason: string | null = null): void => {
      ended = { outcome, reason };
      if (options.run) return;
      if (outcome === "corrected") run.finish();
      else run.finish(outcome === "offline" || outcome === "declined" ? "declined" : outcome === "paused" || outcome === "not-analyzed" || outcome === "cancelled" ? outcome : "succeeded", reason);
    };
    const stop = (): void => {
      if (!run.finished) run.cancel();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      if (options.signal?.aborted) stop();
      hooks.progress?.({ type: "started", runId: run.id, notices: model.notices });

      run.step("Reading the specification");
      const loaded = await load(project, exclude);
      const leftOut = [
        ...loaded.set.documents.filter((d) => !loaded.docs.some((o) => o.path === d.path)).map((d) => ({ what: d.path, reason: "the document has no usable ID; run `speckeeper check`" })),
        ...loaded.docs.flatMap((d) => (d.rules.length < activeRules(d.document).length ? [{ what: d.path, reason: "rules without an ID, or with one that is used twice, were not audited; run `speckeeper check`" }] : [])),
      ];
      run.notAnalyzedAll(leftOut);

      const documents = loaded.docs.map((d) => audited(d, loaded));
      const parts = splitForAudit(documents, options.budgetBytes ?? AUDIT_BUDGET_BYTES);
      const outline = documents.map((d) => ({ id: d.id, kind: d.kind, title: d.title, paths: d.paths, rules: d.rules.length }));
      const questions = decisionsOf(loaded.set).questions.map((q) => ({ title: q.title, rules: [...q.rules] }));
      // The Model goes along as written, so that the answer can reconcile it with the rules (ONT-01). It is in the preview like everything sent.
      const home = loaded.set.domain?.document;
      const modelItem = home?.id != null && home.modelBlock ? outboundItem({ path: `${home.path} (the domain model)`, kind: "hunk", text: home.modelBlock.yaml }, model.redactor) : null;
      const requests = parts.map((part, i): PreparedRequest<AuditResponse> =>
        model.prepare(auditRequest, {
          documents: part, outline, questions, part: [i + 1, parts.length],
          items: [...itemsOf(part, loaded, model), ...(modelItem ? [modelItem] : [])],
          ...(modelItem ? { domain: { id: home!.id!, yaml: modelItem.text } } : {}),
        } satisfies AuditInput),
      );
      plan = { documents: documents.map((d) => d.id), rules: documents.reduce((n, d) => n + d.rules.length, 0), requests: requests.length };
      const earlier = options.run ? run.record.preview : null;
      preview = model.preview(requests);
      run.preview(joinPreviews(earlier, preview));
      hooks.progress?.({ type: "plan", plan, preview });
      const approval = (answer: OutboundPreview["approval"]): void => {
        preview = { ...preview!, approval: answer };
        run.preview(joinPreviews(earlier, preview));
      };
      if (options.offline) {
        approval("declined");
        return end("offline", OFFLINE_REASON);
      }
      if (options.yes) approval("not-required");
      else {
        run.step("Waiting for approval to send the specification");
        run.throwIfCancelled();
        const cancelled = new Promise<never>((_, reject) => run.signal.addEventListener("abort", () => reject(new RunCancelledError()), { once: true }));
        cancelled.catch(() => {});
        const agreed = hooks.approve ? await Promise.race([hooks.approve({ runId: run.id, plan, preview, signal: run.signal }), cancelled]) : false;
        approval(agreed === true ? "approved" : "declined");
        if (typeof agreed === "object") return end("paused", agreed.pause);
        if (!agreed) return end("declined", "what would be sent was not approved");
      }

      const answers: { response: AuditResponse; part: readonly AuditedDocument[] }[] = [];
      let failure: string | null = null;
      for (const [i, part] of parts.entries()) {
        run.throwIfCancelled();
        run.step(parts.length === 1 ? "Reading all documents together" : `Reading related documents together (${i + 1} of ${parts.length})`, { done: i, total: parts.length });
        try {
          answers.push({ response: (await sendInRun(run, model, requests[i]!)).response, part });
        } catch (e) {
          if (!(e instanceof ModelError) || e.kind === "cancelled") throw e;
          failure = e.message;
          run.notAnalyzedAll(part.map((d) => ({ what: d.id, reason: e.message })));
        }
      }
      if (answers.length === 0) return end("not-analyzed", failure);

      run.step("Checking the corrections");
      frozen = clock();
      const time = frozen.toISOString();
      const { answer, unread } = joinAnswers(answers, loaded);
      const planned = planAudit(answer, await specFor(project, exclude, loaded, answer, run.record.model ?? model.model, time, options.allowDirty === true));
      const intended = planned.groups.flatMap((g) => g.files.map((f) => unifiedDiff(f.path, f.base, f.next))).join("");
      /**
       * Keeps the domain model true to the specification as the corrections left it (ONT-01). Rules stay where they
       * are: a pointer to a superseded rule is moved to the rule in force, what the answer proposes for the Model is
       * checked entry by entry and written through `recordDomain`, and observed rules in the tool's own words that call
       * a concept by an alias get its canonical name. A rule a person confirmed, disputed or worded is never touched
       * (AUDIT-08). The files as they were join the copy kept for undo (AUDIT-10). Nobody is asked.
       */
      const upkeep = async (moved: readonly { readonly from: string; readonly to: string }[], dry: boolean, mine: boolean): Promise<{ notes: string[]; suggestions: AuditRecord["suggestions"]; files: string[]; diff: string }> => {
        const done = { notes: [] as string[], suggestions: [] as AuditRecord["suggestions"][number][], files: [] as string[], diff: "" };
        const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
        const domain = set.domain;
        const id = domain?.document.id ?? null;
        if (!domain || id === null) return done;
        const stamp = clock().toISOString();
        const onDisk = (path: string): Uint8Array | null => readIfExists(join(project.projectRoot, path));
        const specPaths = new Set(set.documents.map((d) => d.path));
        const paths = [...new Set(set.documents.flatMap((d) => (d.id === null ? [d.path] : [d.path, evidencePath(d.id)])))];
        const base = new Map(paths.map((path) => [path, onDisk(path)]));
        const fileOf = (path: string, next: Uint8Array | null) => ({ path, area: specPaths.has(path) ? ("spec" as const) : ("state" as const), base: base.get(path) ?? null, middle: null, next });
        // Before the first write: it also notes who wrote each file last.
        const pre = dry ? null : copyForUndo(project, run.id, stamp, paths.map((path) => fileOf(path, null)));

        // 1. What the answer proposes, with addresses as they are after the corrections, checked against the rules in force and the lines that were sent.
        const to = new Map(moved.map((m) => [m.from, m.to]));
        const now = (address: string): string => to.get(address) ?? address;
        const proposed: DomainResponse = answer.model
          ? { ...answer.model, concepts: answer.model.concepts.map((c) => ({ ...c, ...(c.invariants ? { invariants: c.invariants.map(now) } : {}) })), transitions: answer.model.transitions.map((t) => ({ ...t, ...(t.rules ? { rules: t.rules.map(now) } : {}) })) }
          : { concepts: [], actors: [], transitions: [] };
        const addresses = new Set(set.documents.flatMap((d) => (d.id === null || set.byId.get(d.id)!.length !== 1 ? [] : activeRules(d).flatMap((r) => (r.id === null ? [] : [`${d.id}#${r.id}`])))));
        const sent = [...loaded.rules.values()].flatMap((r) => (r.entry?.sources ?? []).filter((src) => !loaded.withheld.has(src.path)));
        const checked = verifyDomain(proposed, { addresses, current: domain.model, cite: citesInMaterial(sent) });

        // 2. Pointers to superseded rules go to the rule in force, in what is written and in what stays.
        /** What is said once it is known that the entry was written. */
        const said: { entry: string; note: string }[] = [];
        const inForce = (pointers: readonly string[], entry: string, owner: string): string[] => [...new Set(pointers.map((p) => {
          const rule = pointerInForce(set, p);
          if (rule === null || rule === p) return p;
          said.push({ entry, note: `${id}: ${owner} pointed to ${p}, which was superseded, and names ${rule}, the rule in force, now` });
          return rule;
        }))];
        const differs = (a: readonly string[], b: readonly string[]): boolean => a.length !== b.length || a.some((v, i) => v !== b[i]);
        const concepts = [...checked.concepts];
        for (const c of domain.model.concepts) {
          const had = c.invariants.map((v) => v.value);
          const at = concepts.findIndex((k) => k.slug === c.slug);
          const next = inForce(at >= 0 && concepts[at]!.invariants ? concepts[at]!.invariants! : had, `concept ${c.slug}`, `the invariants of ${c.name}`);
          for (const added of next.filter((a) => !had.includes(a) && !had.some((h) => pointerInForce(set, h) === a))) said.push({ entry: `concept ${c.slug}`, note: `${id}: ${added} is linked as an invariant of ${c.name}; the rule stays in ${added.slice(0, added.indexOf("#"))}` });
          if (!differs(next, had)) continue;
          if (at >= 0) concepts[at] = { ...concepts[at]!, invariants: next };
          else concepts.push({ slug: c.slug, kind: c.kind, invariants: next });
        }
        const transitions = [...checked.transitions];
        for (const t of domain.model.transitions) {
          const had = t.rules.map((v) => v.value);
          const at = transitions.findIndex((k) => k.slug === t.slug);
          const next = inForce(at >= 0 && transitions[at]!.rules ? transitions[at]!.rules! : had, `transition ${t.slug}`, `transition ${t.slug}`);
          for (const added of next.filter((a) => !had.includes(a) && !had.some((h) => pointerInForce(set, h) === a))) said.push({ entry: `transition ${t.slug}`, note: `${id}: ${added} is linked as a rule of transition ${t.slug}; the rule stays in ${added.slice(0, added.indexOf("#"))}` });
          if (!differs(next, had)) continue;
          if (at >= 0) transitions[at] = { ...transitions[at]!, rules: next };
          else transitions.push({ slug: t.slug, concept: t.concept.value, rules: next });
        }
        const writing = { run, dryRun: dry, yes: true, allowDirty: options.allowDirty === true, ownWritesAreClean: true, now: clock };
        const wrote = await writeModel(project, { concepts, actors: checked.actors, transitions }, writing);
        const dropped = [...checked.dropped, ...wrote.dropped];
        run.rejectEvidence(dropped.map((d) => ({ rule: `the domain model, ${d.what}`, reason: d.reason })));
        const refused = new Set(wrote.dropped.map((d) => d.what));
        done.notes.push(...said.filter((n) => !refused.has(n.entry)).map((n) => n.note), ...dropped.map((d) => `${id}: ${d.what} was not written: ${d.reason}`));

        // 3. Canonical names in observed rules, by the Model as it is now.
        const [after, evidenceAfter] = dry ? [set, evidence] : await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
        const wording = wordingChanges(after, evidenceAfter);
        const applied = wording.changes.length === 0 ? null
          : dry ? await run.wouldApply({ documents: wording.changes }, { allowDirty: options.allowDirty === true })
          : await run.apply({ documents: wording.changes }, { yes: true, allowDirty: options.allowDirty === true, ownWritesAreClean: true, ...(options.observe ? { observe: options.observe } : {}) });
        const rewritten = new Set(applied?.rules.rewritten ?? []);
        const byName = new Map<string, string[]>();
        for (const r of wording.reworded) if (rewritten.has(r.address)) for (const p of r.replaced) byName.set(`${p.canonical}\n${p.alias}`, [...(byName.get(`${p.canonical}\n${p.alias}`) ?? []), r.address]);
        for (const [key, rules] of byName) {
          const [canonical, alias] = key.split("\n");
          done.notes.push(`${rules.length} observed ${rules.length === 1 ? "rule says" : "rules say"} ${canonical} now where ${rules.length === 1 ? "it" : "they"} said "${alias}", the name ${id} gives the concept: ${rules.join(", ")}`);
        }
        for (const skipped of applied?.rules.skipped ?? []) done.notes.push(`${skipped.documentId}#${skipped.ruleId} was not reworded: ${skipped.message}`);
        for (const skipped of applied?.filesSkipped ?? []) done.notes.push(`the rules of ${skipped.path} were not reworded: ${skipped.message}`);
        done.suggestions.push(...wording.left.map((l) => ({ addresses: [l.address], suggestion: `Say ${l.canonical} instead of "${l.alias}"`, reason: `${id} names the concept ${l.canonical}; the rule was left as it is, because ${l.why}` })));

        if (dry) {
          done.diff = [...wrote.writes.map((w) => w.diff), applied?.diff ?? ""].join("");
          return done;
        }
        done.files = paths.filter((path) => !same(base.get(path) ?? null, onDisk(path)));
        done.diff = done.files.map((path) => unifiedDiff(path, base.get(path) ?? null, onDisk(path))).join("");
        if (done.files.length > 0) {
          // The copy for undo covers these files too: as they were before this audit, and as it leaves them.
          const post = copyForUndo(project, run.id, stamp, done.files.map((path) => fileOf(path, onDisk(path))));
          const kept = new Map((mine ? (loadUndoCopy(project)?.files ?? []) : []).map((f) => [f.path, f]));
          for (const f of post.files) {
            const had = kept.get(f.path);
            const own = pre!.files.find((o) => o.path === f.path)!;
            kept.set(f.path, had ? { ...had, after: f.after } : { ...f, own: own.own, ownRules: own.ownRules });
          }
          saveUndoCopy(project, { schema: 1, run: run.id, time: mine ? (loadUndoCopy(project)?.time ?? stamp) : stamp, state: "done", files: [...kept.values()] } satisfies UndoCopy);
        }
        return done;
      };
      const keep = (groups: readonly AuditGroup[], more: Partial<AuditRecord> & { undone?: Outcome["undone"]; domain?: { notes: string[]; suggestions: AuditRecord["suggestions"] } }): void => {
        const { undone = [], ...rest } = more;
        audit = recordOf(planned, groups, { parts: parts.length, dryRun: options.dryRun === true, before: sizeOfSpec(loaded.set), unread, ...rest });
        unrecorded.set(run, { audit, undone });
      };

      if (options.dryRun) {
        frozen = null;
        const kept = await upkeep([], true, false);
        diff = intended + kept.diff;
        keep(planned.groups, { after: planned.after, domain: kept });
        return end("dry-run", "dry run: nothing was written");
      }
      if (planned.groups.length === 0) {
        frozen = null;
        const kept = await upkeep([], false, false);
        if (kept.files.length > 0) {
          written = kept.files;
          diff = kept.diff;
          keep([], { after: sizeOfSpec(await loadSpecSet(project)), undo: true, domain: kept });
          if (failure !== null) run.error(`part of the specification could not be audited: ${failure}`);
          return end("corrected");
        }
        keep([], { after: sizeOfSpec(loaded.set), domain: kept });
        const nothing = audit!.dropped.length === 0 && audit!.suggestions.length === 0;
        run.documents(...loaded.docs.map((d) => ({ path: d.path, id: d.id, state: "unchanged" as const })));
        if (failure !== null) return end("not-analyzed", `part of the specification could not be audited: ${failure}`);
        return end("unchanged", nothing ? "unchanged: nothing needed correcting" : "unchanged: no correction could be made; see what was dropped and suggested");
      }
      if (!options.yes && (await openRepository(project.projectRoot)) === null) {
        run.step("Waiting for a person to confirm the change");
        if (!(hooks.confirmWrite ? await hooks.confirmWrite(intended) : false)) {
          frozen = null;
          keep([], { after: sizeOfSpec(loaded.set), dropped: planned.groups.flatMap((g) => g.asDropped("the change was not confirmed")) });
          return end("declined", "the change was not confirmed");
        }
      }

      run.step("Writing the corrections");
      const wrote = await writeGroups(project, run, planned.groups, time, options);
      frozen = null;
      const files = wrote.done.flatMap((g) => g.files);
      written = files.map((f) => f.path);
      diff = files.map((f) => unifiedDiff(f.path, f.base, f.next)).join("");
      const pairs = wrote.done.flatMap((g) => g.corrections.flatMap((c) => c.moved));
      run.moved(pairs.filter((p, i) => pairs.findIndex((o) => o.from === p.from) === i));
      keep(wrote.done, { after: sizeOfSpec(await loadSpecSet(project)), dropped: wrote.dropped, undo: wrote.undo, undone: wrote.undone });
      if (wrote.stopped !== null) throw wrote.stopped;
      const kept = await upkeep(pairs, false, wrote.undo);
      if (kept.files.length > 0) {
        written = [...new Set([...written, ...kept.files])];
        diff += kept.diff;
      }
      keep(wrote.done, { after: sizeOfSpec(await loadSpecSet(project)), dropped: wrote.dropped, undo: wrote.undo || kept.files.length > 0, undone: wrote.undone, domain: kept });
      if (failure !== null) run.error(`part of the specification could not be audited: ${failure}`);
      if (wrote.done.length === 0 && kept.files.length === 0) return end("unchanged", "unchanged: no correction could be written; see what was dropped");
      end("corrected");
    } catch (e) {
      if (!isCancel(run, e)) throw e;
      ended = { outcome: "cancelled", reason: "stopped on request" };
      // Whose run it is has to know that it was stopped.
      if (options.run) throw e;
      if (!run.finished) run.finish("cancelled", "stopped on request");
    } finally {
      frozen = null;
      options.signal?.removeEventListener("abort", stop);
    }
  };

  let final: RunRecord;
  if (options.run) {
    await work(options.run);
    final = options.run.record;
  } else {
    const lock: ProjectLock = acquireLock(project, "audit");
    try {
      refuseInterrupted(project);
      let mine: Run | undefined;
      try {
        await withRun(project, { command: "audit", args: options.args ?? [], trigger: options.trigger, lock, redact: model.redactor.text, now: clock }, (run) => {
          mine = run;
          return work(run);
        });
      } finally {
        if (mine?.finished) completeAudit(project, mine, options.env);
      }
      final = mine!.record;
    } finally {
      lock.release();
    }
  }
  const outcome: AuditOutcome = !options.run && final.outcome === "failed" ? "failed" : ended.outcome;
  return {
    command: "audit",
    ok: outcome === "corrected" || outcome === "unchanged" || outcome === "dry-run" || outcome === "offline",
    outcome,
    reason: ended.reason,
    runId: final.id,
    provider: final.provider ?? model.provider,
    model: final.model ?? model.model,
    usage: final.usage,
    plan,
    preview,
    audit,
    filesWritten: written,
    diff,
    errors: final.errors,
  };
}

function recordOf(
  planned: AuditPlanned,
  groups: readonly AuditGroup[],
  { unread, dropped = [], undo = false, domain, ...rest }: Pick<AuditRecord, "parts" | "dryRun" | "before"> & Partial<AuditRecord> & { readonly unread: AuditRecord["dropped"]; readonly domain?: { readonly notes: readonly string[]; readonly suggestions: AuditRecord["suggestions"] } | undefined },
): AuditRecord {
  const whole = groups.length === planned.groups.length;
  return {
    after: rest.before,
    ...rest,
    corrections: groups.flatMap((g) => g.corrections),
    dropped: [...unread, ...planned.dropped, ...dropped],
    questions: [...planned.known, ...groups.flatMap((g) => g.questions)],
    suggestions: [...planned.suggestions, ...(domain?.suggestions ?? [])],
    // Notes speak of the whole plan; of a part of it they could be wrong. What was done for the domain model was done.
    notes: [...(whole ? planned.notes : []), ...(domain?.notes ?? [])],
    undo,
  };
}
