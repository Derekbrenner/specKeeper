import type { DocumentSummary } from "../../../server/shared/model.ts";

export type SpecSize = DocumentSummary["size"];

export interface SizeRow {
  readonly part: "rules" | "examples" | "prose" | "decisions" | "rest" | "total";
  readonly name: string;
  /** How many there are; null where there is nothing to count. */
  readonly count: number | null;
  readonly characters: number;
  /** Characters divided by a constant: an estimate, and shown as one. */
  readonly estimatedTokens: number;
}

const NAMES = { rules: "Rules", examples: "Examples", prose: "Prose", decisions: "Decisions", rest: "The rest", total: "Total" } as const;

export const number = (n: number): string => n.toLocaleString("en-US");

/** The parts of a size in the order they are shown, the total last (UI-19). */
export function sizeRows(size: SpecSize): SizeRow[] {
  const counted = (["rules", "examples", "prose", "decisions"] as const).map((part) => ({ part, name: NAMES[part], ...size[part] }));
  return [...counted, { part: "rest", name: NAMES.rest, count: null, ...size.rest }, { part: "total", name: NAMES.total, count: null, ...size.total }];
}

/** A size in one line: the rules, then what each part comes to in estimated tokens, then all of it. */
export function sizeLine(size: SpecSize): string {
  const tokens = (part: "examples" | "prose" | "decisions"): string[] => (size[part].characters > 0 ? [`${number(size[part].estimatedTokens)} of ${part}`] : []);
  const parts = [`about ${number(size.rules.estimatedTokens)} tokens of rule text`, ...tokens("examples"), ...tokens("prose"), ...tokens("decisions")];
  return `${number(size.rules.count)} ${size.rules.count === 1 ? "rule" : "rules"}, ${parts.join(", ")}, about ${number(size.total.estimatedTokens)} in all`;
}
