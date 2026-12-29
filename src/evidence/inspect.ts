import { archivedRules, findRule } from "../documents/index.ts";
import type { Severity, SpecDocument, SpecItem, SpecSet } from "../documents/index.ts";
import { digestText, evidencePath, supplant } from "./file.ts";
import type { EvidenceMap } from "./file.ts";
import type { EvidenceFile, RuleEvidence } from "./schema.ts";

/**
 * What the evidence says about a rule's present text:
 * - `recorded`: the tool wrote this text and nobody has changed it.
 * - `hand`: a person wrote it: no entry, or an entry of hand origin (DOC-07).
 * - `hand-edited`: an observed rule reworded since the tool wrote it (DOC-08).
 * - `stale`: a confirmed, disputed or archived rule whose entry is of another text.
 */
export type RuleProvenance = "recorded" | "hand" | "hand-edited" | "stale";

export function ruleProvenance(rule: SpecItem, entry: RuleEvidence | null | undefined): RuleProvenance {
  if (!entry) return "hand";
  if (entry.digest !== digestText(rule.text)) {
    return rule.label === "observed" && entry.origin !== "hand" ? "hand-edited" : "stale";
  }
  return entry.origin === "hand" ? "hand" : "recorded";
}

/**
 * True when a run may rewrite or retire the rule without asking: it is
 * observed and its text is still the tool's own (DOC-08, NEW-05). The write
 * path enforces this too.
 */
export function mayRewrite(rule: SpecItem, entry: RuleEvidence | null | undefined): boolean {
  return rule.label === "observed" && ruleProvenance(rule, entry) === "recorded";
}

export type EvidenceFindingCode =
  | "invalid-evidence"
  | "evidence-without-document"
  | "evidence-without-rule"
  | "evidence-mismatch"
  | "evidence-stale-dispute"
  | "hand-edited-rule";

/** One disagreement between evidence and Markdown. Shaped like a diagnostic. */
export interface EvidenceFinding {
  readonly severity: Severity;
  readonly code: EvidenceFindingCode;
  readonly message: string;
  /** The Markdown file when the rule exists there, otherwise the evidence file. */
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly documentId: string;
  /** Null when the finding is about the whole file. */
  readonly ruleId: string | null;
  /** True when `check --fix` settles it. */
  readonly repairable: boolean;
}

/**
 * Compares evidence with the documents. Rules without an entry are valid and
 * silent. Markdown is authoritative, so disagreements are notes. Only an
 * evidence file that cannot be read is an error.
 */
export function inspectEvidence(set: SpecSet, evidence: EvidenceMap): EvidenceFinding[] {
  const findings: EvidenceFinding[] = [];
  const allReadable = everyDocumentRead(set);
  for (const [documentId, parsed] of evidence) {
    const path = evidencePath(documentId);
    const at = { path, line: 1, column: 1, documentId, ruleId: null };
    if (!parsed.ok) {
      findings.push({ ...at, severity: "error", code: "invalid-evidence", message: `${parsed.message}; restore it from Git or delete it`, repairable: false });
      continue;
    }
    const holders = set.byId.get(documentId) ?? [];
    if (holders.length === 0) {
      // A document whose ID cannot be read may be the one this file belongs to.
      if (allReadable && Object.keys(parsed.file.rules).length > 0) {
        findings.push({ ...at, severity: "note", code: "evidence-without-document", message: `no document has the ID ${documentId}`, repairable: true });
      }
      continue;
    }
    // Which rules a file has is only certain when it is well formed and the only one with its ID.
    if (holders.length > 1 || set.readOnlyPaths.has(holders[0]!.path)) continue;
    findings.push(...inspectDocument(holders[0]!, parsed.file));
  }
  return findings.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || (a.message < b.message ? -1 : 1)));
}

/** True when every file under the spec root was read and its ID is known. */
export function everyDocumentRead(set: SpecSet): boolean {
  return (
    set.documents.every((d) => d.id !== null) &&
    !set.diagnostics.some((d) => d.code === "unreadable-file" || d.code === "missing-spec-root" || d.code === "skipped-symlink")
  );
}

function inspectDocument(doc: SpecDocument, file: EvidenceFile): EvidenceFinding[] {
  const findings: EvidenceFinding[] = [];
  const documentId = file.document;
  for (const [ruleId, entry] of Object.entries(file.rules)) {
    const rule = findRule(doc, ruleId);
    if (!rule) {
      findings.push({
        severity: "note",
        code: "evidence-without-rule",
        message: `evidence for [${ruleId}], which is not a rule in ${doc.path}`,
        path: evidencePath(documentId),
        line: 1,
        column: 1,
        documentId,
        ruleId,
        repairable: true,
      });
      continue;
    }
    const pos = doc.source!.positionOfByte(rule.tagSpan!.start);
    const at = { severity: "note" as const, path: doc.path, line: pos.line, column: pos.column, documentId, ruleId };
    const provenance = ruleProvenance(rule, entry);
    if (provenance === "hand-edited") {
      findings.push({
        ...at,
        code: "hand-edited-rule",
        message: `observed rule [${ruleId}] was edited by hand and will not be rewritten; remove {observed} to confirm it`,
        repairable: false,
      });
    } else if (provenance === "stale") {
      findings.push({ ...at, code: "evidence-mismatch", message: `the evidence for [${ruleId}] was recorded for different text`, repairable: true });
    }
    if (entry.dispute && rule.label !== "disputed") {
      findings.push({
        ...at,
        code: "evidence-stale-dispute",
        message: `the evidence records a dispute on [${ruleId}], which is not marked {disputed}`,
        repairable: true,
      });
    }
  }
  return findings;
}

/** One change `check --fix` made to an evidence file. */
export interface EvidenceRepair {
  readonly documentId: string;
  readonly ruleId: string | null;
  readonly kind: "removed" | "recorded-as-hand" | "refreshed" | "dispute-cleared";
  readonly message: string;
}

export interface RepairContext {
  readonly commit: string;
  readonly time: string;
}

/**
 * Brings an evidence file in line with its document (APP-06). Pure.
 *
 * - An entry whose rule is gone is removed.
 * - An observed or disputed rule with no entry, as an interrupted run leaves
 *   it, is recorded as hand origin. A confirmed rule needs no entry.
 * - A confirmed, disputed or archived rule with other text is now a person's
 *   wording: origin hand and a new digest. Its sources stay as pointers,
 *   except for a confirmed rule, which is not implemented in its new words:
 *   there they move under `replaces` (PLAN-02).
 * - A dispute on a rule no longer marked `{disputed}` is dropped.
 * - A hand-edited observed rule keeps its entry, because the mismatch is what
 *   protects it from being rewritten (DOC-08).
 */
export function repairEvidence(
  doc: SpecDocument,
  file: EvidenceFile,
  context: RepairContext,
): { readonly file: EvidenceFile; readonly repairs: readonly EvidenceRepair[] } {
  const documentId = file.document;
  const repairs: EvidenceRepair[] = [];
  const rules: Record<string, RuleEvidence> = {};
  for (const [ruleId, entry] of Object.entries(file.rules)) {
    const rule = findRule(doc, ruleId);
    if (!rule) {
      repairs.push({ documentId, ruleId, kind: "removed", message: `removed evidence for ${documentId}#${ruleId}, which is no longer a rule` });
      continue;
    }
    let next = entry;
    if (ruleProvenance(rule, entry) === "stale") {
      next = { ...next, origin: "hand", model: null, time: context.time, digest: digestText(rule.text) };
      // A decision in other words is not built yet: what it cited is kept as what it replaced (PLAN-02).
      if (rule.label === "confirmed") next = supplant(next, { id: ruleId, text: null, time: context.time });
      repairs.push({ documentId, ruleId, kind: "refreshed", message: `recorded the present text of ${documentId}#${ruleId} as hand origin` });
    }
    if (next.dispute && rule.label !== "disputed") {
      const { dispute: _, ...rest } = next;
      next = rest;
      repairs.push({ documentId, ruleId, kind: "dispute-cleared", message: `cleared the dispute on ${documentId}#${ruleId}, which is not marked {disputed}` });
    }
    rules[ruleId] = next;
  }
  const archived = new Set(archivedRules(doc));
  for (const rule of doc.rules) {
    if (rule.id === null || archived.has(rule) || rules[rule.id]) continue;
    if (rule.label !== "observed" && rule.label !== "disputed") continue;
    rules[rule.id] = {
      origin: "hand",
      commit: context.commit,
      time: context.time,
      model: null,
      digest: digestText(rule.text),
      sources: [],
      tests: [],
    };
    repairs.push({
      documentId,
      ruleId: rule.id,
      kind: "recorded-as-hand",
      message: `recorded ${documentId}#${rule.id}, which had no evidence, as hand origin`,
    });
  }
  return { file: { ...file, rules }, repairs };
}
