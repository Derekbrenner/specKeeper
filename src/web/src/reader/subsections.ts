import type { Document, Rule, SubSection } from "../../../server/shared/model.ts";

/** A run of rules as the reader shows it under Requirements: those above the first heading (`sub` null), or one sub-section's. */
export interface RuleGroup {
  readonly sub: SubSection | null;
  /** The rules to show, in file order. */
  readonly rules: readonly Rule[];
}

/**
 * The rules under Requirements in the order of the file (UI-18): first those
 * above the first sub-section heading, then each sub-section with its own.
 *
 * `keep` is the label and tag filter. While nothing is filtered every
 * sub-section is there, one without a rule too, since its heading and prose
 * are part of the document. While something is, a sub-section none of whose
 * rules is kept is left out with its prose, so that what is shown is what was
 * asked for and not a list of empty headings.
 */
export function ruleGroups(doc: Pick<Document, "rules" | "subsections">, keep: (rule: Rule) => boolean, filtered: boolean): RuleGroup[] {
  const byKey = new Map(doc.rules.map((r) => [r.key, r]));
  const placed = new Set(doc.subsections.flatMap((s) => s.ruleKeys));
  const top = doc.rules.filter((r) => !placed.has(r.key) && keep(r));
  const groups: RuleGroup[] = top.length > 0 ? [{ sub: null, rules: top }] : [];
  for (const sub of doc.subsections) {
    const rules = sub.ruleKeys.flatMap((key) => byKey.get(key) ?? []).filter(keep);
    if (rules.length > 0 || !filtered) groups.push({ sub, rules });
  }
  return groups;
}

/** The element ID of a sub-section's heading in the page, for the contents to scroll to. */
export function subSectionAnchor(docKey: string, line: number): string {
  return `sub-${docKey}-${line}`;
}
