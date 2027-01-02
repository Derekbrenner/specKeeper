import { activeRules, allocateLocalId, examplesFor, formatAddress, isLocalId, parseLocalId, projectSize } from "../documents/index.ts";
import type { SpecDocument, SpecItem, SpecSet } from "../documents/index.ts";
import { inspectEvidence, ruleProvenance } from "../evidence/index.ts";
import type { EvidenceFile, EvidenceMap, RuleEvidence } from "../evidence/index.ts";
import type { ReviewMode } from "../project/index.ts";
import { projectLocalIds } from "../write/plan.ts";
import type { ConfirmCandidate, ConfirmSignal, DisputedRule, ReviewModel, ReviewRule } from "./schema.ts";
import type { SyncState } from "./sync-state.ts";

export const MAX_WORTH_CONFIRMING = 10;

export interface ReviewInput {
  readonly projectId: string | null;
  readonly specRoot: string;
  readonly reviewMode: ReviewMode;
  readonly set: SpecSet;
  readonly evidence: EvidenceMap;
  /** Addresses of rules whose cited code is a public interface. */
  readonly publicInterfaces: ReadonlySet<string>;
  readonly sync: SyncState;
}

/** A rule that can be named by address, with its evidence. */
export interface AddressedRule {
  readonly document: SpecDocument;
  readonly documentId: string;
  readonly ruleId: string;
  readonly rule: SpecItem;
  readonly entry: RuleEvidence | null;
  readonly file: EvidenceFile | null;
}

/**
 * Every rule in force that an address leads to, in path and file order.
 * Documents whose ID is unreadable or taken twice, whose front matter is
 * invalid, and rules sharing an ID are left out: `check` reports those.
 */
export function addressedRules(set: SpecSet, evidence: EvidenceMap): AddressedRule[] {
  return set.documents.flatMap((document) => {
    const documentId = document.id;
    if (documentId === null || document.meta === null || set.byId.get(documentId)!.length > 1) return [];
    const parsed = evidence.get(documentId);
    const file = parsed?.ok ? parsed.file : null;
    return activeRules(document).flatMap((rule) => {
      const ruleId = rule.id;
      if (ruleId === null || !isLocalId(ruleId) || document.rules.filter((r) => r.id === ruleId).length > 1) return [];
      return [{ document, documentId, ruleId, rule, entry: file?.rules[ruleId] ?? null, file }];
    });
  });
}

export function reviewRule({ document, documentId, ruleId, rule, entry }: AddressedRule): ReviewRule {
  return {
    address: formatAddress(documentId, ruleId),
    documentId,
    ruleId,
    path: document.path,
    line: rule.line,
    label: rule.label as ReviewRule["label"],
    text: rule.text,
    examples: examplesFor(document, rule).map((e) => e.text),
    provenance: ruleProvenance(rule, entry),
    evidence: entry && {
      origin: entry.origin,
      commit: entry.commit,
      time: entry.time,
      model: entry.model,
      sources: entry.sources,
      tests: entry.tests,
    },
  };
}

/** Builds the review model. Pure: `loadReview` gathers the input. */
export function buildReview(input: ReviewInput): ReviewModel {
  const { set, evidence, reviewMode } = input;
  const rules = addressedRules(set, evidence);
  const disputed = rules.filter((r) => r.rule.label === "disputed");
  const observed = rules.filter((r) => r.rule.label === "observed");
  const isRegression = (r: AddressedRule): boolean => r.entry?.dispute?.status === "regression";
  // A proposed rule is numbered as the write path would number it, across the project (ADDR-04).
  const usedIds = disputed.length > 0 ? projectLocalIds(set, evidence) : new Set<string>();
  const describe = (r: AddressedRule): DisputedRule => disputedRule(r, usedIds);
  const handEdited = observed.map(reviewRule).filter((r) => r.provenance === "hand-edited");

  const documents = set.documents.map((doc) => {
    const active = activeRules(doc);
    const count = (label: string): number => active.filter((r) => r.label === label).length;
    return {
      path: doc.path,
      id: doc.id,
      title: doc.meta?.title ?? null,
      rules: {
        confirmed: count("confirmed"),
        observed: count("observed"),
        disputed: count("disputed"),
        awaitingReview: reviewMode === "all" ? count("observed") : 0,
      },
    };
  });
  const total = (key: keyof ReviewModel["totals"]["rules"]): number => documents.reduce((n, d) => n + d.rules[key], 0);

  return {
    projectId: input.projectId,
    specRoot: input.specRoot,
    reviewMode,
    disputes: disputed.filter((r) => !isRegression(r)).map(describe),
    regressions: disputed.filter(isRegression).map(describe),
    worthConfirming: worthConfirming(observed, input.publicInterfaces),
    awaitingReview: reviewMode === "all" ? observed.map(reviewRule) : [],
    documents,
    totals: {
      documents: documents.length,
      rules: { confirmed: total("confirmed"), observed: total("observed"), disputed: total("disputed"), awaitingReview: total("awaitingReview") },
    },
    handEdited,
    uncoveredPaths: input.sync.uncoveredPaths === null ? null : [...input.sync.uncoveredPaths],
    lastSyncedCommit: input.sync.lastSyncedCommit,
    problems: [...set.diagnostics, ...inspectEvidence(set, evidence)]
      .filter((d) => d.severity === "error")
      .map(({ path, line, message }) => ({ path, line, message }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line)),
    sizes: projectSize(set.documents),
  };
}

function disputedRule(item: AddressedRule, usedIds: ReadonlySet<string>): DisputedRule {
  const { document, documentId, ruleId, entry } = item;
  const rule = reviewRule(item);
  const resolve = `speckeeper resolve ${rule.address}`;
  const commands = { regression: `${resolve} --regression`, intended: `${resolve} --intended`, dismiss: `${resolve} --dismiss <reason>` };
  const d = entry?.dispute;
  if (!d) return { ...rule, dispute: null, commands };
  const { prefix, number } = parseLocalId(ruleId);
  return {
    ...rule,
    dispute: {
      kind: d.kind,
      commit: d.commit,
      path: d.path,
      hunk: d.hunk,
      before: d.before,
      after: d.after,
      time: d.time,
      sources: d.sources,
      tests: d.tests,
      proposed: d.proposed && {
        address: number === null ? null : formatAddress(documentId, allocateLocalId(document, prefix, usedIds)),
        text: d.proposed.text,
        example: d.proposed.example ?? null,
      },
    },
    commands,
  };
}

const WEIGHT: Record<ConfirmSignal, number> = { "likely-decision": 4, untested: 2, "public-interface": 1 };

/**
 * The short list of NEW-06: observed rules with a reason to decide on them.
 * One the model flagged as a likely decision comes first, then untested ones,
 * then public interfaces; signals add up and ties keep reading order. Rules
 * with no such signal are not listed. Neither are hand-edited ones, which
 * have a list of their own.
 */
function worthConfirming(observed: readonly AddressedRule[], publicInterfaces: ReadonlySet<string>): ConfirmCandidate[] {
  const candidates = observed.flatMap((item): ConfirmCandidate[] => {
    const rule = reviewRule(item);
    if (rule.provenance === "hand-edited") return [];
    const hint = item.entry?.confirm_hint;
    const signals: ConfirmSignal[] = [];
    if (hint !== undefined) signals.push("likely-decision");
    if ((item.entry?.tests ?? []).length === 0) signals.push("untested");
    if (publicInterfaces.has(rule.address)) signals.push("public-interface");
    if (signals.length === 0) return [];
    const why = [
      ...(signals.includes("untested") ? ["No covering test is recorded."] : []),
      ...(signals.includes("public-interface") ? ["The cited code is a public interface."] : []),
    ];
    return [{ ...rule, reason: hint ?? why.join(" "), signals }];
  });
  const weight = (c: ConfirmCandidate): number => c.signals.reduce((n, s) => n + WEIGHT[s], 0);
  return candidates.sort((a, b) => weight(b) - weight(a)).slice(0, MAX_WORTH_CONFIRMING);
}

/** Why `status --strict` fails; empty when it passes (REV-06, REV-08). */
export function strictFailures(model: ReviewModel): string[] {
  const failures: string[] = [];
  const add = (n: number, one: string, many: string): void => void (n > 0 && failures.push(`${n} ${n === 1 ? one : many}`));
  add(model.totals.rules.disputed, "disputed rule", "disputed rules");
  add(model.totals.rules.awaitingReview, "rule awaiting review", "rules awaiting review");
  add(model.problems.length, "error", "errors");
  return failures;
}
