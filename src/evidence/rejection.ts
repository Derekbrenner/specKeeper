import { parseLocalId } from "../documents/index.ts";
import { digestText } from "./file.ts";
import type { EvidenceFile, RejectedRule } from "./schema.ts";

/** Lines `from` to `to` of a file, 1-based and inclusive, joined by `\n`; null when the file is shorter. */
export function sourceLines(content: string, [from, to]: readonly [number, number]): string | null {
  const lines = splitLines(content);
  return to > lines.length ? null : lines.slice(from - 1, to).join("\n");
}

function splitLines(content: string): string[] {
  const lines = content.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** A rule a run is about to add. */
export interface RuleProposal {
  /** The prefix it would be numbered under, such as LASER. */
  readonly prefix: string;
  readonly text: string;
  /** Where it cites the analyzed code. */
  readonly sources: readonly { readonly path: string; readonly lines: readonly [number, number] }[];
}

export interface Rejection {
  readonly rejected: RejectedRule;
  /**
   * - `same-text`: word for word what was rejected.
   * - `same-lines`: other words, but the same prefix and citing the same code.
   */
  readonly match: "same-text" | "same-lines";
}

/**
 * Whether a proposal is a rule a person rejected and whose cited lines are
 * unchanged, so that it must not be proposed again (DOC-11). Pure.
 *
 * `readSource` gives a file's content at the commit being analyzed, or null
 * when it is not there. Cited lines are unchanged when the same text is still
 * at the same line numbers, or, after code above them moved it, inside or
 * overlapping the lines the proposal cites. A rejection that cites nothing
 * holds for its exact text for good.
 */
export function findRejection(
  file: EvidenceFile | null | undefined,
  proposal: RuleProposal,
  readSource: (path: string) => string | null,
): Rejection | null {
  const digest = digestText(proposal.text);
  let loose: Rejection | null = null;
  for (const rejected of file?.rejected ?? []) {
    const sameText = rejected.digest === digest;
    const samePrefix = rejected.id !== null && parseLocalId(rejected.id).prefix === proposal.prefix;
    if (!sameText && !samePrefix) continue;
    const found = rejected.sources.map((s) => locate(s, proposal, readSource));
    if (found.some((f) => f === null)) continue;
    if (sameText) return { rejected, match: "same-text" };
    if (found.some((f) => f!.cited)) loose ??= { rejected, match: "same-lines" };
  }
  return loose;
}

/** Where rejected lines are now: null when changed, else whether the proposal cites any of them. */
function locate(
  source: RejectedRule["sources"][number],
  proposal: RuleProposal,
  readSource: (path: string) => string | null,
): { readonly cited: boolean } | null {
  const content = readSource(source.path);
  if (content === null) return null;
  const lines = splitLines(content);
  const height = source.lines[1] - source.lines[0] + 1;
  const isAt = (start: number): boolean =>
    start >= 1 && start + height - 1 <= lines.length && digestText(lines.slice(start - 1, start - 1 + height).join("\n")) === source.digest;
  const ranges = proposal.sources.filter((s) => s.path === source.path).map((s) => s.lines);
  const overlaps = (start: number): boolean => ranges.some(([from, to]) => start <= to && start + height - 1 >= from);
  if (isAt(source.lines[0])) return { cited: overlaps(source.lines[0]) };
  for (const [from, to] of ranges) {
    for (let start = from - height + 1; start <= Math.min(to, lines.length); start += 1) if (isAt(start)) return { cited: true };
  }
  return null;
}
