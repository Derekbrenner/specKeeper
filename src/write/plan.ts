import { activeRules, findRule, isBarePrefix, parseDocument, usedLocalIds } from "../documents/index.ts";
import type { SpecDocument, SpecItem, SpecSet } from "../documents/index.ts";
import { applyOperation, createDocument } from "../edits/index.ts";
import type { EditEffect, EditFailureReason, EditOperation, NewDocument } from "../edits/index.ts";
import {
  RejectedRuleSchema,
  RemovedRuleSchema,
  RuleEvidenceSchema,
  digestText,
  emptyEvidence,
  evidencePath,
  isEmptyEvidence,
  parseEvidence,
  repairEvidence,
  ruleProvenance,
  sameEvidence,
  serializeEvidence,
  spentIds,
} from "../evidence/index.ts";
import { DomainEvidenceSchema } from "../evidence/index.ts";
import type { DomainEvidence, EvidenceFile, EvidenceMap, EvidenceRepair, RejectedRule, RemovedRule, RuleEvidence } from "../evidence/index.ts";

/**
 * A rule's evidence as a caller gives it. Leave `digest` out: the write path
 * records the text it wrote, and keeps the digest it had when it wrote none.
 */
export type EvidenceDraft = Omit<RuleEvidence, "digest"> & { readonly digest?: string };

/**
 * New evidence for a rule: the whole entry, null to remove it, or a function
 * of the present entry and the rule as it stands after the operation. A
 * function must be pure: it runs again when a file changes during the write.
 */
export type EvidenceUpdate =
  | EvidenceDraft
  | null
  | ((current: RuleEvidence | null, rule: SpecItem, superseded?: SupersededRule) => EvidenceDraft | null);

/** For the evidence of a `supersede` step's replacement: the rule it took the place of, as it was. */
export interface SupersededRule {
  readonly id: string;
  readonly text: string;
  readonly entry: RuleEvidence | null;
}

/** One edit operation and the evidence for the rule it produces. */
export interface ChangeStep {
  readonly operation: EditOperation;
  /** For `add` the new rule, for `supersede` the replacement, otherwise the rule named. Not for `allocate-ids` or `tag`. */
  readonly evidence?: EvidenceUpdate;
  /** Skip the step unless the rule's text is still this, the text the caller decided on. */
  readonly expectText?: string;
}

/** Everything one command wants done to one document and its evidence. */
export interface DocumentChange {
  /** Relative to the project root, with forward slashes, under the spec root. */
  readonly path: string;
  /** Create the document first. Its rules are `add` steps, so they can carry evidence. */
  readonly create?: Omit<NewDocument, "rules">;
  /**
   * Create the document from these bytes instead: a copy of another project's
   * document (`speckeeper copy`). Refused when the file exists or the bytes are
   * not a writable document. The steps then apply to it.
   */
  readonly createFrom?: Uint8Array;
  readonly steps?: readonly ChangeStep[];
  /** Evidence changes that go with no Markdown change, by local rule ID. */
  readonly evidence?: Readonly<Record<string, EvidenceUpdate>>;
  /**
   * Rejections to record (DOC-11), with a `remove` step for the rule. One whose
   * rule is still in the document afterwards, because its step was skipped, is
   * not recorded. The IDs are never allocated again.
   */
  readonly reject?: readonly RejectedRule[];
  /**
   * Rules a person removed whose cited code is still there (PLAN-03), to
   * record as code to remove. One with an ID already recorded replaces it.
   */
  readonly removed?: readonly RemovedRule[];
  /** IDs of recorded removals to take off the list: the person dismissed them. */
  readonly dismissRemoved?: readonly string[];
  /**
   * For a document of kind `domain`: the code its concepts and transitions
   * cite (ONT-02), replacing what the evidence held. Null, or one that cites
   * nothing, takes it out; left out, what is recorded stays.
   */
  readonly domain?: DomainEvidence | null;
  /** Bring the evidence in line with the Markdown afterwards (APP-06). */
  readonly repairEvidence?: boolean;
  /**
   * Delete the document and the evidence of its rules. Refused while it has a
   * rule in force: move or retire those first. Not with steps or `create`.
   */
  readonly delete?: boolean;
}

/** Who is acting. A tool run may touch only observed rules whose text is its own (TRUST-01, DOC-08). */
export type Actor = "tool" | "person";

export interface PlanContext {
  readonly actor: Actor;
  /** HEAD, or "unknown". */
  readonly commit: string;
  readonly time: string;
  /** IDs in use or spent in the project, this document's included: what an allocated number counts on from (ADDR-04). Default: the document's own. */
  readonly usedIds?: ReadonlySet<string> | undefined;
}

/** Every local ID the project has used, in any document: active, archived or spent. */
export function projectLocalIds(set: SpecSet, evidence: EvidenceMap): Set<string> {
  return new Set([...set.documents.flatMap(usedLocalIds), ...[...evidence.values()].flatMap((parsed) => (parsed.ok ? spentIds(parsed.file) : []))]);
}

export type SkipReason =
  | "path-rejected"
  | "uncommitted-changes"
  | "changed-during-write"
  | "missing-file"
  | "already-exists"
  | "not-writable"
  | "invalid-evidence"
  | "write-failed"
  | "has-rules"
  | Exclude<EditFailureReason, StepSkipReason>;

type StepSkipReason = Extract<EditFailureReason, "unknown-rule" | "rule-archived" | "label-mismatch"> | "rule-changed" | "hand-edited" | "human-decision";

/** A rule a step left alone while the rest of the file went ahead. */
export interface SkippedRule {
  readonly documentId: string;
  readonly ruleId: string;
  readonly reason: StepSkipReason;
  readonly message: string;
}

/** What one document and its evidence file will become, from the bytes both had. */
export interface FilePlan {
  readonly path: string;
  readonly documentId: string;
  readonly document: SpecDocument;
  readonly base: Uint8Array | null;
  /** Null when the document is deleted. */
  readonly next: Uint8Array | null;
  readonly markdownChanged: boolean;
  readonly evidenceFile: string;
  readonly evidenceBase: Uint8Array | null;
  /** Null when there is to be no evidence file. */
  readonly evidenceNext: Uint8Array | null;
  readonly evidenceChanged: boolean;
  readonly effects: readonly EditEffect[];
  readonly skippedRules: readonly SkippedRule[];
  readonly repairs: readonly EvidenceRepair[];
}

export type PlanResult =
  | { readonly ok: true; readonly plan: FilePlan }
  | { readonly ok: false; readonly reason: SkipReason; readonly message: string };

/** Refusals about one rule having moved on since the caller looked. They skip the step, not the file. */
function isRuleLevel(reason: EditFailureReason): reason is Extract<EditFailureReason, StepSkipReason> {
  return reason === "unknown-rule" || reason === "rule-archived" || reason === "label-mismatch";
}

/** Why a document refuses writes, in words that say what to do about it. */
export function blockedMessage(doc: SpecDocument): string {
  const bare = doc.rules.map((r) => r.id).filter((id): id is string => id !== null && isBarePrefix(id));
  const shared = [...new Set(bare.filter((id, i) => bare.indexOf(id) !== i))];
  if (shared.length > 0) {
    return shared
      .map((id) => `several rules are tagged [${id}], so which example belongs to which is unclear; number them by hand, such as [${id}-01] and [${id}-02], with their examples`)
      .join("; ");
  }
  const blocking = doc.diagnostics.filter((d) => d.blocksWrites);
  return `the document cannot be written to: ${blocking.map((d) => `line ${d.line}: ${d.message}`).join("; ")}`;
}

/**
 * Works out a document's new bytes and evidence. Pure apart from
 * `readEvidence`, so it can run again on newer bytes (APP-03).
 */
export function planDocument(
  change: DocumentChange,
  base: Uint8Array | null,
  readEvidence: (path: string) => Uint8Array | null,
  context: PlanContext,
): PlanResult {
  const { path } = change;
  let bytes: Uint8Array;
  if (change.create && change.createFrom) throw new Error(`give create or createFrom for ${path}, not both`);
  if (change.createFrom) {
    if (base !== null) return { ok: false, reason: "already-exists", message: "the file already exists" };
    bytes = change.createFrom;
  } else if (change.create) {
    if (base !== null) return { ok: false, reason: "already-exists", message: "the file already exists" };
    const created = createDocument(change.create, { path });
    if (!created.ok) return { ok: false, reason: fileReason(created.error.reason), message: created.error.message };
    bytes = created.bytes;
  } else {
    if (base === null) return { ok: false, reason: "missing-file", message: "the file does not exist" };
    bytes = base;
  }
  let doc = parseDocument(bytes, path);
  if (change.delete) {
    if (change.create || change.createFrom || (change.steps ?? []).length > 0) throw new Error(`a document that is deleted takes no other change: ${path}`);
    if (doc.id === null) return { ok: false, reason: "not-writable", message: blockedMessage(doc) };
    const inForce = activeRules(doc).length;
    if (inForce > 0) return { ok: false, reason: "has-rules", message: `the document still has ${inForce} ${inForce === 1 ? "rule" : "rules"} in force; move or retire ${inForce === 1 ? "it" : "them"} first` };
  } else if (!doc.writable || doc.id === null) return { ok: false, reason: "not-writable", message: blockedMessage(doc) };
  const documentId = doc.id;

  const evidenceFile = evidencePath(documentId);
  const evidenceBase = readEvidence(evidenceFile);
  let before: EvidenceFile | null = null;
  if (evidenceBase !== null) {
    const parsed = parseEvidence(evidenceBase, documentId);
    if (!parsed.ok) {
      return { ok: false, reason: "invalid-evidence", message: `${evidenceFile}: ${parsed.message}; restore it from Git or delete it` };
    }
    before = parsed.file;
  }
  const rules: Record<string, RuleEvidence> = change.delete ? {} : { ...before?.rules };
  const rejected: RejectedRule[] = [...(before?.rejected ?? [])];

  /** Applies an update. `written` is true when the tool or person just wrote this very text. */
  const record = (id: string, update: EvidenceUpdate, written: boolean, superseded?: SupersededRule): void => {
    const rule = findRule(doc, id)!;
    const current = rules[id] ?? null;
    const draft = typeof update === "function" ? update(current, rule, superseded) : update;
    if (draft === null) {
      delete rules[id];
      return;
    }
    const digest = draft.digest ?? (written || current === null ? digestText(rule.text) : current.digest);
    const next = RuleEvidenceSchema.parse({ ...draft, digest });
    // The same facts recorded again keep their time, so a rerun changes no bytes.
    rules[id] = current !== null && sameEvidence(current, next) ? current : next;
  };
  const dropDispute = (id: string): void => {
    const current = rules[id];
    if (!current?.dispute) return;
    const { dispute: _, ...rest } = current;
    rules[id] = rest;
  };

  // Spent IDs: rejected, removed or recorded as spent before, or by this very change.
  const reservedIds = [...spentIds(before), ...[...(change.reject ?? []), ...(change.removed ?? [])].flatMap((r) => (r.id === null ? [] : [r.id]))];
  // IDs that leave the text with this change: they stay spent (DOC-03). A document that is deleted leaves all it ever used.
  const leaving = new Set<string>(change.delete ? usedLocalIds(doc) : []);

  const effects: EditEffect[] = [];
  const skippedRules: SkippedRule[] = [];
  for (const { operation, evidence, expectText } of change.steps ?? []) {
    const named = operation.op === "add" || operation.op === "allocate-ids" || operation.op === "drop-stale-tags" || operation.op === "set-section" || operation.op === "set-subsection" || operation.op === "set-meta" ? null : (operation.id ?? null);
    if (named !== null) {
      const refusal = guard(doc, operation, named, rules[named] ?? null, expectText, context.actor);
      if (refusal) {
        skippedRules.push({ documentId, ruleId: named, ...refusal });
        continue;
      }
    }
    const was = operation.op === "supersede" ? findRule(doc, operation.id) : undefined;
    const result = applyOperation(bytes, operation, { path, reservedIds, ...(context.usedIds === undefined ? {} : { usedIds: context.usedIds }) });
    if (!result.ok) {
      const { reason, message, id } = result.error;
      if (named !== null && isRuleLevel(reason)) {
        skippedRules.push({ documentId, ruleId: id ?? named, reason, message });
        continue;
      }
      return { ok: false, reason: fileReason(reason), message };
    }
    bytes = result.bytes;
    doc = result.document;
    const effect = result.effects[0]!;
    effects.push(effect);
    switch (effect.op) {
      case "add":
        // An entry left by a rule someone deleted says nothing about the new one.
        delete rules[effect.id];
        if (evidence !== undefined) record(effect.id, evidence, true);
        break;
      case "supersede":
        dropDispute(effect.id);
        delete rules[effect.newId];
        if (evidence !== undefined) record(effect.newId, evidence, true, { id: effect.id, text: was?.text ?? "", entry: rules[effect.id] ?? null });
        break;
      case "remove":
      case "cut":
        delete rules[effect.id];
        leaving.add(effect.id);
        break;
      case "section":
      case "meta":
        break;
      case "allocate-ids":
        for (const { to } of effect.allocated) delete rules[to];
        break;
      case "tag":
        // Tags are in the front matter only: they are no part of what the evidence describes.
        break;
      case "retire":
      case "set-marker":
        if (effect.op === "retire" || effect.to !== "disputed") dropDispute(effect.id);
        if (evidence !== undefined) record(effect.id, evidence, false);
        break;
      case "rewrite": {
        const written = operation.op === "rewrite" && operation.text !== undefined;
        if (evidence !== undefined) record(effect.id, evidence, written);
        else if (written && effect.changed && rules[effect.id]) {
          record(effect.id, (current) => handOrTool(current!, context), true);
        }
        break;
      }
    }
  }

  for (const [id, update] of Object.entries(change.delete ? {} : (change.evidence ?? {}))) {
    if (findRule(doc, id)) record(id, update, false);
    else skippedRules.push({ documentId, ruleId: id, reason: "unknown-rule", message: `no rule [${id}] in ${documentId}` });
  }
  for (const item of change.reject ?? []) {
    const next = RejectedRuleSchema.parse(item);
    if (next.id !== null && findRule(doc, next.id)) continue;
    const key = (r: RejectedRule): string => JSON.stringify([r.id, r.digest, r.sources.map((s) => [s.path, s.lines, s.digest])]);
    if (!rejected.some((r) => key(r) === key(next))) rejected.push(next);
  }

  let removed: RemovedRule[] = [...(before?.removed ?? [])];
  for (const item of change.removed ?? []) {
    const next = RemovedRuleSchema.parse(item);
    // A rule that is still in force, because its step was skipped, was not removed.
    if (activeRules(doc).some((r) => r.id === next.id)) continue;
    removed = [...removed.filter((r) => r.id !== next.id), next];
  }
  const dismissed = new Set(change.dismissRemoved ?? []);
  removed = removed.filter((r) => !dismissed.has(r.id));
  const { removed: _removed, spent: _spent, domain: citedBefore, ...kept } = before ?? emptyEvidence(documentId);
  // The code the domain model cites (ONT-02): as given, otherwise as it was. It goes with a document that is deleted.
  const cited = change.delete ? null : change.domain === undefined ? citedBefore : change.domain === null ? null : DomainEvidenceSchema.parse(change.domain);
  let after: EvidenceFile = { ...kept, rules, rejected, ...(removed.length > 0 ? { removed } : {}), ...(cited == null ? {} : { domain: cited }) };
  let repairs: readonly EvidenceRepair[] = [];
  if (change.repairEvidence) ({ file: after, repairs } = repairEvidence(doc, after, context));
  // A rule someone deleted from the file left only its evidence, which is dropped here: its ID stays spent.
  for (const r of repairs) if (r.kind === "removed" && r.ruleId !== null) leaving.add(r.ruleId);
  // Only what the text does not show is written down; what it shows is counted from the text.
  const shown = new Set(change.delete ? [] : usedLocalIds(doc));
  const known = new Set(spentIds(after));
  const spent = [...new Set([...(before?.spent ?? []), ...leaving])].filter((id) => !shown.has(id) && (before?.spent?.includes(id) || !known.has(id))).sort();
  if (spent.length > 0) after = { ...after, spent };

  // Compared by meaning, so a file someone reformatted is not rewritten for that alone.
  const evidenceChanged =
    before === null ? !isEmptyEvidence(after) : serializeEvidence(before) !== serializeEvidence(after);
  const evidenceNext = !evidenceChanged
    ? evidenceBase
    : isEmptyEvidence(after)
      ? null
      : Buffer.from(serializeEvidence(after), "utf8");

  return {
    ok: true,
    plan: {
      path,
      documentId,
      document: doc,
      base,
      next: change.delete ? null : bytes,
      markdownChanged: change.delete === true || base === null || Buffer.compare(base, bytes) !== 0,
      evidenceFile,
      evidenceBase,
      evidenceNext,
      evidenceChanged,
      effects,
      skippedRules,
      repairs,
    },
  };
}

function fileReason(reason: EditFailureReason): SkipReason {
  return isRuleLevel(reason) ? "unexpected-result" : reason;
}

/** A person's rewording is of hand origin. A tool's keeps what was known. */
function handOrTool(current: RuleEvidence, context: PlanContext): EvidenceDraft {
  const { digest: _, ...rest } = current;
  return context.actor === "person" ? { ...rest, origin: "hand", model: null, time: context.time } : { ...rest, time: context.time };
}

function guard(
  doc: SpecDocument,
  operation: EditOperation,
  id: string,
  entry: RuleEvidence | null,
  expectText: string | undefined,
  actor: Actor,
): Pick<SkippedRule, "reason" | "message"> | null {
  const rule = doc.rules.find((r) => r.id === id);
  if (!rule) return null; // The edit engine reports it.
  if (expectText !== undefined && rule.text !== expectText) {
    return { reason: "rule-changed", message: `rule [${id}] was reworded since it was read; left alone` };
  }
  if (actor === "person" || operation.op === "set-marker") return null;
  if (operation.op === "remove") {
    return { reason: "human-decision", message: `only a person rejects a rule; a run moves [${id}] to History instead` };
  }
  if (rule.label !== "observed") {
    return { reason: "human-decision", message: `rule [${id}] is ${rule.label}; only a person changes it` };
  }
  const provenance = ruleProvenance(rule, entry);
  if (provenance !== "recorded") {
    const why = provenance === "hand" ? "was written by hand" : "was edited by hand";
    return { reason: "hand-edited", message: `observed rule [${id}] ${why}; left alone` };
  }
  return null;
}
