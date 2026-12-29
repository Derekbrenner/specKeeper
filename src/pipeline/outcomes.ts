/**
 * What follows from a sync's findings (GIT-05, GIT-06, GIT-09, DOC-08, DOC-11).
 * The model reported what the code does; everything here is fixed rules over
 * that report, the rule's label and its evidence. Nothing here asks a model,
 * reads a file or writes one: the result is edit operations for the write path.
 *
 * | Rule is                     | changed                         | removed            | unchanged            |
 * |-----------------------------|---------------------------------|--------------------|----------------------|
 * | observed, the tool's words  | rewritten in place, same ID     | retired to History | nothing              |
 * | observed, a person's words  | left alone and reported         | left alone         | nothing              |
 * | confirmed                   | marked {disputed}, text as is   | marked {disputed}  | nothing              |
 * | disputed or known regression| its record follows a new change | likewise           | cleared when restored|
 * | confirmed, not implemented  | left alone and reported         | left alone         | marked implemented   |
 *
 * The last row is a requirement entered ahead of its code (`speckeeper add`,
 * an agent's tool call, `speckeeper copy` or by hand) that cites no code yet. Code
 * that is not there cannot have changed or gone, so no dispute is raised.
 * When the model reports that the code does what the rule says and cites
 * lines this very change wrote, those lines are recorded and the rule is
 * implemented from then on, and disputed like any other when they change.
 *
 * New behavior is added as an observed rule, unless the document has it or a
 * person rejected it.
 */
import { activeRules, examplesFor, formatAddress } from "../documents/index.ts";
import type { SpecDocument, SpecItem } from "../documents/index.ts";
import { changeDigest, mayRewrite } from "../evidence/index.ts";
import type { Dispute, EvidenceFile, RuleEvidence, SourceReference } from "../evidence/index.ts";
import { findQuote, limitRules } from "../model/index.ts";
import type { VerifiedFinding, VerifiedRule } from "../model/index.ts";
import type { ChangeStep, EvidenceDraft, EvidenceUpdate } from "../write/index.ts";
import { hunkText, hunkTouches } from "./hunks.ts";
import type { Hunk } from "./hunks.ts";
import { normalizeRuleText, sortProposals } from "./match.ts";
import type { MatchedProposal, SuppressedProposal } from "./match.ts";
import { classifyFile } from "./plan.ts";

export interface OutcomeContext {
  /** The commit analyzed: HEAD. */
  readonly commit: string;
  readonly time: string;
  /** The model that answered. */
  readonly model: string;
  /** The net diff of each changed file the findings may cite, as it was sent. */
  readonly hunks: ReadonlyMap<string, readonly Hunk[]>;
  /** A changed file as it is after the change, as it was sent; null when it is gone or is not one of the changed files. */
  readonly after: (path: string) => string | null;
  /** A file at the analyzed commit, unredacted, to compare with what a rejected rule cited (DOC-11). */
  readonly source: (path: string) => string | null;
  /** The commit to name for a change to this file. Attribution only (GIT-02). */
  readonly commitOf: (path: string) => Promise<string>;
  /** New rules one run adds to a document. */
  readonly maxRules: number;
}

/** A dispute as a report shows it. */
export interface DisputeNote {
  readonly address: string;
  readonly kind: Dispute["kind"];
  readonly commit: string;
  readonly path: string;
  readonly hunk: string;
  readonly before: string;
  readonly after: string;
  /** What `resolve --intended` would write; null when the behavior was removed. */
  readonly proposed: { readonly text: string; readonly example: string | null } | null;
  /** See `changeDigest`. */
  readonly changeDigest: string;
}

export interface Outcomes {
  /** Edits to the document, in the order to apply them. */
  readonly steps: ChangeStep[];
  /** Evidence changes that go with no edit, by rule ID. */
  readonly evidence: Record<string, EvidenceUpdate>;
  /** Disputes this run raises. */
  readonly disputed: DisputeNote[];
  /** Rules already disputed, or known regressions, that another change now contradicts: their record follows it. */
  readonly updated: DisputeNote[];
  /** Disputes and known regressions cleared because the code does what the rule says again. */
  readonly restored: { readonly address: string; readonly was: Dispute["status"] }[];
  /** Rules the model reported as still describing the code. */
  readonly unchanged: string[];
  /** Requirements that cited no code and that this change implements: the lines it wrote are now their citation. */
  readonly implemented: string[];
  /** Findings that changed nothing, each with why: a person's wording, a test alone, a dispute already raised. */
  readonly leftAlone: { readonly address: string; readonly reason: string }[];
  /** Findings not raised because a person dismissed that change. */
  readonly suppressed: { readonly address: string; readonly reason: string }[];
  /** New behavior the document already has. */
  readonly matched: MatchedProposal[];
  /** New behavior held back because a person rejected it (DOC-11). */
  readonly held: SuppressedProposal[];
  /** New behavior beyond the limit for one run. */
  readonly overLimit: { readonly prefix: string; readonly text: string }[];
}

const lf = (s: string): string => s.replace(/\r\n?/g, "\n");
const isTest = (path: string): boolean => classifyFile(path, "") === "test";

/** The change a finding is about: the hunks of the file it cites that reach into the cited lines, or all of that file's when none does. */
function attribute(sources: readonly SourceReference[], side: "before" | "after", hunks: OutcomeContext["hunks"]): { path: string; hunk: string; digest: string; attributable: boolean } | null {
  for (const attributable of [true, false]) {
    for (const path of new Set(sources.map((s) => s.path))) {
      const all = hunks.get(path) ?? [];
      const cited = sources.filter((s) => s.path === path);
      const chosen = attributable ? all.filter((h) => cited.some((s) => hunkTouches(h, side, s.lines))) : all;
      if (chosen.length === 0) continue;
      const hunk = hunkText(chosen);
      return { path, hunk, digest: changeDigest(path, hunk), attributable };
    }
  }
  return null;
}

/** Decides what one document's verified findings change. `findings` are those for this document only. */
export async function decideOutcomes(document: SpecDocument, file: EvidenceFile | null, findings: readonly VerifiedFinding[], context: OutcomeContext): Promise<Outcomes> {
  const documentId = document.id!;
  const out: Outcomes = { steps: [], evidence: {}, disputed: [], updated: [], restored: [], unchanged: [], implemented: [], leftAlone: [], suppressed: [], matched: [], held: [], overLimit: [] };
  const rules = new Map(activeRules(document).flatMap((r): [string, SpecItem][] => (r.id === null ? [] : [[r.id, r]])));
  const fresh: VerifiedRule[] = [];
  const base = { origin: "sync" as const, commit: context.commit, time: context.time, model: context.model };
  /** What a rule's entry keeps when its behavior is recorded anew. */
  const kept = (current: RuleEvidence | null): Partial<RuleEvidence> => ({
    ...(current?.confirm_hint === undefined ? {} : { confirm_hint: current.confirm_hint }),
    ...(current?.dismissed === undefined ? {} : { dismissed: current.dismissed }),
    ...(current?.sessions === undefined ? {} : { sessions: current.sessions }),
  });
  /** The entry a dispute is recorded beside. A rule without one was written by hand (DOC-07). */
  const withDispute = (dispute: Dispute): EvidenceUpdate => (current): EvidenceDraft => {
    if (current === null) return { origin: "hand", commit: context.commit, time: context.time, model: null, sources: [], tests: [], dispute };
    const { digest: _, ...rest } = current;
    return { ...rest, dispute };
  };

  for (const finding of findings) {
    if (finding.kind === "behavior_new") {
      fresh.push({ prefix: finding.rule, text: finding.proposed.text, example: finding.proposed.example, confirm_hint: null, sources: finding.sources, tests: finding.tests });
      continue;
    }
    const id = finding.rule;
    const rule = rules.get(id);
    if (!rule) continue; // Gone since it was asked about; the next sync asks again.
    const address = formatAddress(documentId, id);
    const entry = file?.rules[id] ?? null;
    const leave = (reason: string): void => void out.leftAlone.push({ address, reason });

    /** A disputed rule the model says the code agrees with again: cleared when the lines the dispute cited bear it out. */
    const restore = (): void => {
      const dispute = entry?.dispute;
      const quoted = (dispute?.sources ?? []).filter((s) => s.quote !== undefined);
      if (!dispute || quoted.length === 0) return leave("the model reports that the code does what the rule says, but nothing is recorded to check that against; resolve it by hand");
      const present = (s: SourceReference): boolean => {
        const text = context.after(s.path);
        return text !== null && findQuote(lf(text), s.quote!) !== null;
      };
      // A change it cited must be undone: the cited new lines gone, or the cited removed lines back.
      const undone = dispute.kind === "changed" ? quoted.some((s) => context.hunks.has(s.path) && !present(s)) : quoted.some(present);
      if (!undone) return leave("the model reports that the code does what the rule says, but the lines the dispute cites are as they were; the dispute stands");
      out.steps.push({ operation: { op: "set-marker", id, label: "confirmed", expectLabel: "disputed" }, expectText: rule.text });
      out.restored.push({ address, was: dispute.status });
    };

    /**
     * A confirmed rule that cites no code yet, however it was entered: one
     * typed into the Markdown may have no evidence at all. A change cannot
     * have broken what is not known to be built (REQ-07).
     */
    const awaited = rule.label === "confirmed" && (entry?.sources.length ?? 0) === 0;
    /** The model says the code does what an awaited rule says: believed when it cites lines this change wrote. */
    const implement = (): boolean => {
      if (!awaited || finding.sources.length === 0 || finding.sources.every((s) => isTest(s.path))) return false;
      if (attribute(finding.sources, "after", context.hunks)?.attributable !== true) return false;
      out.evidence[id] = (current): EvidenceDraft => {
        const { digest: _, ...rest } = current ?? { origin: "hand" as const, time: context.time, model: null, digest: undefined };
        return {
          ...rest,
          commit: context.commit,
          sources: finding.sources,
          tests: finding.tests,
          implemented: { commit: context.commit, by: "sync", tool: "sync", time: context.time, note: `${context.model} reported that this change does what the rule says` },
        };
      };
      out.implemented.push(address);
      return true;
    };

    if (finding.kind === "behavior_unchanged") {
      if (rule.label === "disputed") restore();
      else if (!implement()) out.unchanged.push(address);
      continue;
    }

    const changed = finding.kind === "behavior_changed";
    const sameText = changed && normalizeRuleText(finding.proposed.text) === normalizeRuleText(rule.text);
    if (sameText && rule.label !== "observed") {
      // The rule, rewritten to describe the code, is the rule: the code does not contradict it.
      if (rule.label === "disputed") restore();
      else if (!implement()) out.unchanged.push(address);
      continue;
    }
    if (awaited) {
      leave(`the requirement is not implemented yet: it cites no code, so this change cannot have ${changed ? "changed" : "removed"} its behavior. Once the code is written, cite it with \`speckeeper implement ${address}\``);
      continue;
    }
    // A changed test alone changes no rule (GIT-09): what the code does is read from the code.
    if (finding.sources.every((s) => isTest(s.path))) {
      leave("the finding cites tests only, and a changed test alone changes no rule");
      continue;
    }

    if (rule.label === "observed") {
      // DOC-08: a person's wording is never rewritten, and never retired.
      if (!mayRewrite(rule, entry)) {
        leave(`the rule was ${entry && entry.origin !== "hand" ? "edited" : "written"} by hand, so it is not ${changed ? "rewritten" : "retired"}; ${changed ? `the code now reads: ${finding.proposed.text}` : "the behavior is gone from the code"}`);
        continue;
      }
      if (!changed) {
        out.steps.push({ operation: { op: "retire", id, expectLabel: "observed" }, expectText: rule.text });
        continue;
      }
      const examples = examplesFor(document, rule).map((e) => e.text);
      if (sameText && examples[0] === finding.proposed.example) {
        out.unchanged.push(address);
        continue;
      }
      out.steps.push({
        operation: { op: "rewrite", id, ...(sameText ? {} : { text: finding.proposed.text }), example: finding.proposed.example, expectLabel: "observed" },
        evidence: (current) => ({ ...kept(current), ...base, sources: finding.sources, tests: finding.tests }),
        expectText: rule.text,
      });
      continue;
    }

    // Confirmed, or disputed already: the text is a person's and stays (GIT-05, GIT-09).
    const change = attribute(finding.sources, changed ? "after" : "before", context.hunks);
    if (change === null) {
      leave("the finding cites no file this range changed");
      continue;
    }
    const dismissed = entry?.dismissed ?? [];
    if (dismissed.some((d) => d.change_digest === change.digest)) {
      out.suppressed.push({ address, reason: "this change was dismissed" });
      continue;
    }
    if (!change.attributable && dismissed.some((d) => d.path === change.path)) {
      out.suppressed.push({ address, reason: `this range did not change the lines the finding cites, and a change to ${change.path} was dismissed for this rule` });
      continue;
    }
    const existing = rule.label === "disputed" ? (entry?.dispute ?? null) : null;
    if (existing && (!change.attributable || changeDigest(existing.path, existing.hunk) === change.digest)) {
      leave(existing.status === "regression" ? "already listed as a known regression for this change" : "already disputed for this change");
      continue;
    }
    const dispute: Dispute = {
      status: existing?.status ?? "open",
      kind: changed ? "changed" : "removed",
      commit: await context.commitOf(change.path),
      path: change.path,
      hunk: change.hunk,
      // What the rule describes stays the starting point, however many changes later.
      before: existing?.before ?? finding.before,
      after: finding.after ?? "The behavior is no longer in the code.",
      sources: finding.sources,
      tests: finding.tests,
      proposed: changed ? { text: finding.proposed.text, example: finding.proposed.example } : null,
      time: context.time,
      model: context.model,
    };
    const note: DisputeNote = {
      address,
      kind: dispute.kind,
      commit: dispute.commit,
      path: dispute.path,
      hunk: dispute.hunk,
      before: dispute.before,
      after: dispute.after,
      proposed: changed ? { text: finding.proposed.text, example: finding.proposed.example } : null,
      changeDigest: change.digest,
    };
    if (rule.label === "disputed") {
      out.evidence[id] = withDispute(dispute);
      out.updated.push(note);
    } else {
      out.steps.push({ operation: { op: "set-marker", id, label: "disputed", expectLabel: "confirmed" }, evidence: withDispute(dispute), expectText: rule.text });
      out.disputed.push(note);
    }
  }

  // New behavior: only what the document does not have and nobody rejected (NEW-05, DOC-11).
  const sorted = sortProposals(fresh, document, file, context.source);
  const { kept: added, over } = limitRules(sorted.fresh, context.maxRules);
  out.matched.push(...sorted.matched);
  out.held.push(...sorted.suppressed);
  out.overLimit.push(...over.map(({ prefix, text }) => ({ prefix, text })));
  for (const rule of added) {
    out.steps.push({
      operation: { op: "add", prefix: rule.prefix, label: "observed", text: rule.text, example: rule.example },
      evidence: { ...base, sources: rule.sources, tests: rule.tests },
    });
  }
  return out;
}
