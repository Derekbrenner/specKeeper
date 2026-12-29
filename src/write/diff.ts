/**
 * Unified diffs of text files, in the form `git diff` prints and `git apply`
 * reads. Own code, because the diff matters most where Git may be missing.
 */

const CONTEXT = 3;

/** Lines with their `\n`. The last one may lack it. A `\r` stays part of its line. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

interface Edit {
  readonly kind: " " | "-" | "+";
  readonly line: string;
}

/** An edit script between two line lists: common ends first, then Myers. */
function editScript(a: readonly string[], b: readonly string[]): Edit[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const keep = (lines: readonly string[]): Edit[] => lines.map((line) => ({ kind: " ", line }));
  return [
    ...keep(a.slice(0, head)),
    ...shortestEdit(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...keep(a.slice(a.length - tail)),
  ];
}

function shortestEdit(a: readonly string[], b: readonly string[]): Edit[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((line) => ({ kind: "+", line }));
  if (m === 0) return a.map((line) => ({ kind: "-", line }));
  // furthest.get(k): how far into `a` the best path on diagonal k (i - j) reaches.
  const furthest = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];
  const goesDown = (v: Map<number, number>, k: number, d: number): boolean => k === -d || (k !== d && v.get(k - 1)! < v.get(k + 1)!);
  search: for (let d = 0; d <= n + m; d += 1) {
    trace.push(new Map(furthest));
    for (let k = -d; k <= d; k += 2) {
      let i = goesDown(furthest, k, d) ? furthest.get(k + 1)! : furthest.get(k - 1)! + 1;
      while (i < n && i - k < m && a[i] === b[i - k]) i += 1;
      furthest.set(k, i);
      if (i >= n && i - k >= m) break search;
    }
  }
  const edits: Edit[] = [];
  let i = n;
  let j = m;
  for (let d = trace.length - 1; d >= 0; d -= 1) {
    const v = trace[d]!;
    const k = i - j;
    const down = goesDown(v, k, d);
    const fromI = d === 0 ? 0 : v.get(down ? k + 1 : k - 1)!;
    const fromJ = d === 0 ? 0 : fromI - (down ? k + 1 : k - 1);
    const startI = d === 0 || down ? fromI : fromI + 1;
    while (i > startI) {
      i -= 1;
      j -= 1;
      edits.push({ kind: " ", line: a[i]! });
    }
    if (d === 0) break;
    edits.push(down ? { kind: "+", line: b[fromJ]! } : { kind: "-", line: a[fromI]! });
    i = fromI;
    j = fromJ;
  }
  return edits.reverse();
}

const label = (prefix: string, path: string): string => `${prefix}${path}${path.includes(" ") ? "\t" : ""}`;

const decode = (bytes: Uint8Array | null): string =>
  bytes === null ? "" : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

/**
 * The unified diff of one file. A null side is a file that does not exist.
 * Empty when no line differs.
 */
export function unifiedDiff(path: string, before: Uint8Array | null, after: Uint8Array | null): string {
  const edits = editScript(splitLines(decode(before)), splitLines(decode(after)));
  if (edits.every((e) => e.kind === " ")) return "";
  const out = [
    before === null ? "--- /dev/null\n" : `--- ${label("a/", path)}\n`,
    after === null ? "+++ /dev/null\n" : `+++ ${label("b/", path)}\n`,
  ];
  let oldLine = 1;
  let newLine = 1;
  let at = 0;
  for (;;) {
    let first = at;
    while (first < edits.length && edits[first]!.kind === " ") first += 1;
    if (first === edits.length) break;
    const start = Math.max(at, first - CONTEXT);
    oldLine += start - at;
    newLine += start - at;
    // The hunk ends where more unchanged lines follow than two contexts hold.
    let last = first;
    for (let i = first; i < edits.length && i - last <= 2 * CONTEXT + 1; i += 1) if (edits[i]!.kind !== " ") last = i;
    const end = Math.min(edits.length, last + 1 + CONTEXT);
    const hunk = edits.slice(start, end);
    const oldCount = hunk.filter((e) => e.kind !== "+").length;
    const newCount = hunk.filter((e) => e.kind !== "-").length;
    const range = (from: number, count: number): string => `${count === 0 ? from - 1 : from}${count === 1 ? "" : `,${count}`}`;
    out.push(`@@ -${range(oldLine, oldCount)} +${range(newLine, newCount)} @@\n`);
    for (const e of hunk) out.push(e.kind + e.line + (e.line.endsWith("\n") ? "" : "\n\\ No newline at end of file\n"));
    oldLine += oldCount;
    newLine += newCount;
    at = end;
  }
  return out.join("");
}
