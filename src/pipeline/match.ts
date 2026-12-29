/**
 * Matching for reruns of `speckeeper document` (NEW-05, DOC-08, DOC-11):
 * which proposed rules the document already has, which a person rejected, and
 * which are new. Pure. Only new rules are ever written; a matched rule is
 * left exactly as it is, whatever its label and whoever worded it.
 */
import { activeRules, parseLocalId } from "../documents/index.ts";
import type { SpecDocument } from "../documents/index.ts";
import { digestText, findRejection } from "../evidence/index.ts";
import type { EvidenceFile } from "../evidence/index.ts";
import type { VerifiedRule } from "../model/index.ts";

/**
 * How a proposal was recognized as a rule the document has:
 * - `text`: the same sentence, case, spacing and final punctuation aside.
 * - `recorded-text`: the sentence the tool wrote before a person reworded the rule (DOC-08).
 * - `citation`: other words, but the same prefix and a citation of the same
 *   file with the same quote or the same lines. A guess: see `sortProposals`.
 */
export type MatchKind = "text" | "recorded-text" | "citation";

export interface MatchedProposal {
  readonly prefix: string;
  readonly text: string;
  /** The local ID of the rule it is. */
  readonly rule: string;
  readonly by: MatchKind;
}

export interface SuppressedProposal {
  readonly prefix: string;
  readonly text: string;
  /** The ID the rejected rule had; null when it never had one. */
  readonly rejected: string | null;
  /** `same-text`: word for word. `same-lines`: other words, same prefix, citing rejected lines that have not changed. */
  readonly by: "same-text" | "same-lines";
}

export interface SortedProposals {
  /** New behavior, in the model's order. */
  readonly fresh: VerifiedRule[];
  readonly matched: MatchedProposal[];
  /** Not proposed again: a person rejected them and the lines they cited are unchanged. */
  readonly suppressed: SuppressedProposal[];
  /** Said twice in one answer; the first was kept. */
  readonly repeated: VerifiedRule[];
}

/** A sentence without what varies between two writings of it. */
export const normalizeRuleText = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!;:\s]+$/, "");

/**
 * Sorts verified proposals for one document.
 *
 * A proposal is a rule the document has when, among its rules in force,
 * 1. one reads the same (`text`), or
 * 2. one was written by the tool with these words and since reworded by a
 *    person (`recorded-text`), or
 * 3. one has the same prefix and evidence that cites the same file with the
 *    same quote or the same line range (`citation`).
 *
 * The third is a heuristic for a live model, which words things differently
 * on every run. It errs both ways: a reworded rule that quotes another line of
 * the same code is taken for new and added a second time, and a second
 * behavior that shares a prefix and a quote with a recorded rule is taken for
 * known and left out. Both show in the run's report. Archived rules never
 * match, so behavior that came back can be recorded again.
 *
 * A proposal that is none of these is checked against the rejections (DOC-11)
 * with `findRejection`, and both of its answers are believed: `same-lines`
 * can hide a different rule that shares a prefix and cites rejected lines,
 * until those lines change. That is the safe side of a promise never to
 * propose a rejected rule again, and the report names what was held back.
 */
export function sortProposals(
  proposals: readonly VerifiedRule[],
  document: SpecDocument | null,
  evidence: EvidenceFile | null,
  readSource: (path: string) => string | null,
): SortedProposals {
  const rules = document === null ? [] : activeRules(document).filter((r) => r.id !== null);
  const sorted: SortedProposals = { fresh: [], matched: [], suppressed: [], repeated: [] };
  const seen = new Set<string>();

  for (const proposal of proposals) {
    const { prefix, text } = proposal;
    const plain = normalizeRuleText(text);
    const digest = digestText(text);
    const match = (rule: string, by: MatchKind): void => void sorted.matched.push({ prefix, text, rule, by });

    const same = rules.find((r) => normalizeRuleText(r.text) === plain);
    if (same) {
      match(same.id!, "text");
      continue;
    }
    const reworded = rules.find((r) => evidence?.rules[r.id!]?.digest === digest);
    if (reworded) {
      match(reworded.id!, "recorded-text");
      continue;
    }
    const cited = rules.find((r) => {
      if (parseLocalId(r.id!).prefix !== prefix) return false;
      const recorded = evidence?.rules[r.id!]?.sources ?? [];
      return recorded.some((s) =>
        proposal.sources.some((p) => p.path === s.path && ((s.quote !== undefined && s.quote === p.quote) || (s.lines[0] === p.lines[0] && s.lines[1] === p.lines[1]))),
      );
    });
    if (cited) {
      match(cited.id!, "citation");
      continue;
    }
    const rejection = findRejection(evidence, { prefix, text, sources: proposal.sources.map((s) => ({ path: s.path, lines: s.lines })) }, readSource);
    if (rejection) {
      sorted.suppressed.push({ prefix, text, rejected: rejection.rejected.id, by: rejection.match });
      continue;
    }
    if (seen.has(plain)) {
      sorted.repeated.push(proposal);
      continue;
    }
    seen.add(plain);
    sorted.fresh.push(proposal);
  }
  return sorted;
}
