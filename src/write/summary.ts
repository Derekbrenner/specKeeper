import { formatAddress } from "../documents/index.ts";
import type { EditEffect } from "../edits/index.ts";
import type { EvidenceRepair } from "../evidence/index.ts";
import type { SkipReason, SkippedRule } from "./plan.ts";

/** Proposed evidence or a rule dropped before writing, reported by the caller (NEW-04). */
export interface EvidenceRejection {
  /** The rule's address, or its text when it never got one. */
  readonly rule: string;
  readonly reason: string;
}

export interface SkippedFile {
  readonly path: string;
  readonly reason: SkipReason;
  readonly message: string;
}

/**
 * - `written`: files were changed.
 * - `unchanged`: there was nothing to write.
 * - `dry-run`: `diff` shows what would be written.
 * - `declined`: without Git, nobody confirmed the diff (APP-04).
 */
export type WriteOutcome = "written" | "unchanged" | "dry-run" | "declined";

/** What a writing command did, for `--json` and for `formatWriteSummary` (REV-04). Rules are `doc#ID` addresses. */
export interface WriteSummary {
  readonly outcome: WriteOutcome;
  /** HEAD when the command ran, or "unknown". */
  readonly revision: string;
  /** Written, or for a dry run or a declined write, that would have been. Markdown before its evidence. */
  readonly filesWritten: readonly string[];
  readonly filesSkipped: readonly SkippedFile[];
  readonly rules: {
    readonly added: readonly string[];
    readonly rewritten: readonly string[];
    readonly retired: readonly string[];
    /** Rejected by a person and taken out of the document (NEW-10). */
    readonly removed: readonly string[];
    readonly superseded: readonly { readonly from: string; readonly to: string }[];
    readonly confirmed: readonly string[];
    readonly disputed: readonly string[];
    /** Marker set to `{observed}`. */
    readonly observed: readonly string[];
    readonly allocated: readonly { readonly from: string; readonly to: string }[];
    readonly skipped: readonly SkippedRule[];
    /** Rules, and documents by their ID, whose tags were changed. Absent when there are none. */
    readonly tagged?: readonly string[];
    /** Rules taken out of their document to go on in another, where they are among `added`. Absent when there are none. */
    readonly cut?: readonly string[];
    /** Prose written, as `document: heading`, and `document: front matter` for title, paths and links. Absent when there is none. */
    readonly prose?: readonly string[];
  };
  readonly evidenceRejected: readonly EvidenceRejection[];
  readonly evidenceRepaired: readonly EvidenceRepair[];
  /** Unified diff of every file in `filesWritten`. */
  readonly diff: string;
}

export function summarizeRules(
  files: readonly { readonly documentId: string; readonly effects: readonly EditEffect[]; readonly skippedRules: readonly SkippedRule[] }[],
): WriteSummary["rules"] {
  const added: string[] = [];
  const rewritten = new Set<string>();
  const retired: string[] = [];
  const removed: string[] = [];
  const superseded: { from: string; to: string }[] = [];
  const marked = { confirmed: [] as string[], disputed: [] as string[], observed: [] as string[] };
  const allocated: { from: string; to: string }[] = [];
  const tagged = new Set<string>();
  const cut: string[] = [];
  const prose: string[] = [];
  for (const { documentId, effects } of files) {
    const address = (id: string): string => formatAddress(documentId, id);
    for (const e of effects) {
      if (!e.changed) continue;
      if (e.op === "add") added.push(address(e.id));
      else if (e.op === "rewrite") rewritten.add(address(e.id));
      else if (e.op === "retire") retired.push(address(e.id));
      else if (e.op === "remove") removed.push(address(e.id));
      else if (e.op === "supersede") superseded.push({ from: address(e.id), to: address(e.newId) });
      else if (e.op === "tag") tagged.add(e.id === null ? documentId : address(e.id));
      else if (e.op === "set-marker") marked[e.to].push(address(e.id));
      else if (e.op === "cut") cut.push(address(e.id));
      else if (e.op === "section") prose.push(`${documentId}: ${e.heading}`);
      else if (e.op === "meta") prose.push(`${documentId}: front matter`);
      else allocated.push(...e.allocated.map((a) => ({ from: address(a.from), to: address(a.to) })));
    }
  }
  return { added, rewritten: [...rewritten], retired, removed, superseded, ...marked, allocated, skipped: files.flatMap((f) => f.skippedRules), ...(tagged.size > 0 ? { tagged: [...tagged] } : {}), ...(cut.length > 0 ? { cut } : {}), ...(prose.length > 0 ? { prose: [...new Set(prose)] } : {}) };
}

/** The summary as every writing command prints it. A dry run or a declined write starts with the diff. */
export function formatWriteSummary(summary: WriteSummary): string {
  const { outcome, rules } = summary;
  const lines: string[] = [];
  const list = (title: string, items: readonly string[]): void => {
    if (items.length > 0) lines.push(`${title}:`, ...items.map((i) => `  ${i}`));
  };
  const moves = (items: readonly { from: string; to: string }[]): string[] => items.map((i) => `${i.from} -> ${i.to}`);
  if (outcome === "unchanged") lines.push("Nothing was written.");
  if (outcome === "declined") lines.push("Nothing written: the change was not confirmed.");
  list(outcome === "written" ? "Files written" : "Files that would be written", summary.filesWritten);
  list("Files skipped", summary.filesSkipped.map((f) => `${f.path}: ${f.message}`));
  list("Rules added", rules.added);
  list("Rules rewritten", rules.rewritten);
  list("Rules retired", rules.retired);
  list("Rules rejected and removed", rules.removed);
  list("Rules superseded", moves(rules.superseded));
  list("Rules confirmed", rules.confirmed);
  list("Rules marked observed", rules.observed);
  list("IDs allocated", moves(rules.allocated));
  list("Tags changed", rules.tagged ?? []);
  list("Rules moved out", rules.cut ?? []);
  list("Prose written", rules.prose ?? []);
  list("Disputes raised", rules.disputed);
  list("Rules left alone", rules.skipped.map((s) => `${formatAddress(s.documentId, s.ruleId)}: ${s.message}`));
  list("Evidence rejected", summary.evidenceRejected.map((r) => `${r.rule}: ${r.reason}`));
  list("Evidence repaired", summary.evidenceRepaired.map((r) => r.message));
  return (outcome === "dry-run" ? summary.diff : "") + lines.join("\n") + "\n";
}

/**
 * True when part of the work failed. A file skipped for its uncommitted
 * changes is reported and is not a failure (APP-04).
 */
export function writeFailed(summary: WriteSummary): boolean {
  return summary.outcome === "declined" || summary.filesSkipped.some((f) => f.reason !== "uncommitted-changes");
}
