/** Unified diff text of one file, taken apart into hunks, to find the change a finding is about (GIT-05). Pure. */

export interface Hunk {
  /** From its `@@` line to the line before the next one, ending in a line break. */
  readonly text: string;
  /** First line and line count in the file before the change. */
  readonly before: readonly [number, number];
  /** First line and line count in the file after the change. */
  readonly after: readonly [number, number];
}

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** The hunks of `fileDiff` output. A content line starts with a space, a sign or a backslash, never with `@@`. */
export function splitHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let lines: string[] = [];
  let ranges: { before: [number, number]; after: [number, number] } | null = null;
  const close = (): void => {
    if (ranges) hunks.push({ text: lines.join("\n") + "\n", ...ranges });
  };
  const all = diff.split("\n");
  if (all.at(-1) === "") all.pop();
  for (const line of all) {
    const header = HEADER.exec(line);
    if (header) {
      close();
      lines = [];
      ranges = { before: [Number(header[1]), Number(header[2] ?? 1)], after: [Number(header[3]), Number(header[4] ?? 1)] };
    }
    if (ranges) lines.push(line);
  }
  close();
  return hunks;
}

/** Whether a hunk, context included, reaches into these lines of the file on one side of the change. */
export function hunkTouches(hunk: Hunk, side: "before" | "after", [first, last]: readonly [number, number]): boolean {
  const [start, count] = hunk[side];
  // A side with no lines sits between two lines of the file.
  const end = count === 0 ? start : start + count - 1;
  return first <= end && last >= start;
}

/** What a dispute may hold of a change, in lines: more than a person reads, less than a generated file. */
export const MAX_HUNK_LINES = 400;

/** The hunks as one text, cut after `MAX_HUNK_LINES` lines with a line that says so. */
export function hunkText(hunks: readonly Hunk[]): string {
  const lines = hunks.flatMap((h) => h.text.replace(/\n$/, "").split("\n"));
  if (lines.length <= MAX_HUNK_LINES) return hunks.map((h) => h.text).join("");
  return [...lines.slice(0, MAX_HUNK_LINES), `\\ ${lines.length - MAX_HUNK_LINES} more lines of this change are not shown`].join("\n") + "\n";
}
