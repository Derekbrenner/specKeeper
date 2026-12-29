/**
 * Where one named test begins and ends in a file, in any language (CHECK-01).
 *
 * There is no parser per language. A test is found by its name and delimited
 * by the two things nearly every language shares:
 *
 * - Its name stands in a call or a definition: quoted after `(` or a word
 *   (`test("laser hits"`, `it 'laser hits' do`), or as a word of its own
 *   (`def test_laser_hits`, `fn laser_hits()`). When the call opened on an
 *   earlier line, as in `test.each([...])("laser", ...)`, it starts there.
 *   Decorators and attributes directly above belong to it.
 * - It ends at the first line that is indented no deeper than its start,
 *   once every bracket opened since is closed. Closing words such as `end`
 *   are included, and lines inside a multi-line string end nothing.
 *
 * When that gives no certain answer (the name stands in a table of data or
 * inside a longer string, or the brackets never balance), the answer is the
 * whole file: a change is then seen too often, never too seldom. Every place
 * that has the name counts, so two tests of one name are compared together.
 *
 * What it cannot see: code outside the test that it relies on, such as shared
 * helpers, setup hooks, a table defined elsewhere or a class-level decorator.
 */

/** First and last line, 1-based and inclusive. */
export type LineRange = readonly [number, number];

export interface TestBlock {
  /** The lines of the test joined by `\n`; of the whole file when it could not be told apart. */
  readonly text: string;
  /** Where they are: more than one range when the name stands in several places. */
  readonly ranges: readonly LineRange[];
  /** True when the test could not be told apart and the whole file stands for it. */
  readonly wholeFile: boolean;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
const isBlank = (line: string): boolean => line.trim() === "";
/** A line that is only a comment. `#[` is a Rust attribute, and `#word` a C directive that says nothing about indentation either. */
const isComment = (line: string): boolean => /^(?:\/\/|\/\*|\*(?:\s|\/|$)|#(?!\[)|--(?:\s|$))/.test(line.trimStart());
const isAnnotation = (line: string): boolean => /^(?:@|#\[|\[)/.test(line.trimStart());
/** Goes on with what a line of the same indentation began. */
const isContinuation = (line: string): boolean => /^(?:\{|(?:end|rescue|ensure|else|elsif|elif|except|finally|catch|done|fi|begin)\b)/.test(line.trimStart());
/** Begins by closing something, so it belongs to an earlier line of the same indentation. */
const isCloser = (line: string): boolean => /^[)\]}`]/.test(line.trimStart());
const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_$]/u.test(c);
const QUOTES = "\"'`";

/** Reads brackets and strings line by line. An apostrophe with no partner on its line is taken as text. */
class Scanner {
  depth = 0;
  /** The delimiter of the multi-line string the last line ended in. */
  open: string | null = null;

  read(line: string): void {
    if (this.open === null && isComment(line)) return;
    for (let i = 0; i < line.length; i += 1) {
      if (this.open !== null) {
        const end = closing(line, i, this.open);
        if (end < 0) return;
        i = end + this.open.length - 1;
        this.open = null;
        continue;
      }
      const c = line[i]!;
      if (c === "\\") i += 1;
      else if ("([{".includes(c)) this.depth += 1;
      else if (")]}".includes(c)) this.depth -= 1;
      else if (QUOTES.includes(c)) {
        const triple = c.repeat(3);
        const mark = line.startsWith(triple, i) ? triple : c;
        const end = closing(line, i + mark.length, mark);
        if (end >= 0) i = end + mark.length - 1;
        else if (mark === triple || c === "`") {
          this.open = mark;
          return;
        }
      }
    }
  }
}

function closing(line: string, from: number, mark: string): number {
  for (let i = from; i < line.length; i += 1) {
    if (line[i] === "\\") i += 1;
    else if (line.startsWith(mark, i)) return i;
  }
  return -1;
}

/** The line a statement that reaches `at` starts on: back over closers and leading dots to the line that opened it. */
function startOf(lines: readonly string[], at: number): number {
  let start = at;
  while (start > 0) {
    const line = lines[start]!;
    const closer = isCloser(line);
    if (!closer && !line.trimStart().startsWith(".")) break;
    let up = start - 1;
    while (up >= 0 && (isBlank(lines[up]!) || (closer ? indentOf(lines[up]!) > indentOf(line) : indentOf(lines[up]!) >= indentOf(line)))) up -= 1;
    if (up < 0) break;
    start = up;
  }
  return start;
}

/** Decorators and attributes directly above, those over several lines included. */
function withAnnotations(lines: readonly string[], start: number): number {
  let top = start;
  for (let at = start - 1; at >= 0 && !isBlank(lines[at]!); at -= 1) {
    if (isComment(lines[at]!)) continue;
    const head = startOf(lines, at);
    if (indentOf(lines[head]!) !== indentOf(lines[start]!) || !isAnnotation(lines[head]!)) break;
    top = head;
    at = head;
  }
  return top;
}

/** The last line of the statement that starts at `start` and holds `name`; null when no end is certain. */
function endOf(lines: readonly string[], start: number, name: number): number | null {
  const base = indentOf(lines[start]!);
  const scanner = new Scanner();
  /** `... do` is closed by `end`, not by a bracket. */
  let needsEnd = false;
  for (let at = start; at < lines.length; at += 1) {
    const line = lines[at]!;
    const inside = scanner.open !== null;
    scanner.read(line);
    if (scanner.open !== null || at < name) continue;
    if (at === name && /\bdo\b(?:\s*\|[^|]*\|)?\s*$/.test(line)) needsEnd = true;
    if (needsEnd && !inside && indentOf(line) === base && /^end\b/.test(line.trimStart())) needsEnd = false;
    if (scanner.depth !== 0 || needsEnd) continue;
    let next = at + 1;
    while (next < lines.length && (isBlank(lines[next]!) || isComment(lines[next]!))) next += 1;
    if (next >= lines.length) return at;
    const indent = indentOf(lines[next]!);
    // Brackets were miscounted, as a pattern such as /[(]/ makes them, or this closes what is around the test: either way it is the end.
    if (indent === base && isCloser(lines[next]!)) return next;
    if (indent < base || (indent === base && !isContinuation(lines[next]!))) return at;
  }
  return null;
}

/** The test of that name in a file, or null when the file does not hold the name. Pure. */
export const testBlock = (content: string, name: string): TestBlock | null => testFinder(content)(name);

/** `testBlock` for several names of one file, which is read through once. */
export function testFinder(content: string): (name: string) => TestBlock | null {
  const text = content.replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const whole: TestBlock = { text, ranges: [[1, Math.max(1, lines.length)]], wholeFile: true };

  // Backslashes do not count, as for whether a test is there at all.
  const kept: string[] = [];
  const offsets: number[] = [];
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") starts.push(i + 1);
    if (text[i] === "\\") continue;
    kept.push(text[i]!);
    offsets.push(i);
  }
  const plain = kept.join("");
  const lineAt = (offset: number): number => {
    let [low, high] = [0, starts.length - 1];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (starts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };

  return (name) => {
    const wanted = name.replaceAll("\\", "");
    const places: [number, number][] = [];
    if (wanted !== "") for (let i = plain.indexOf(wanted); i >= 0; i = plain.indexOf(wanted, i + 1)) places.push([offsets[i]!, offsets[i + wanted.length - 1]! + 1]);
    return places.length === 0 ? null : delimit({ text, lines, starts, lineAt, whole }, wanted, places);
  };
}

interface Read {
  readonly text: string;
  readonly lines: readonly string[];
  /** Where each line starts. */
  readonly starts: readonly number[];
  readonly lineAt: (offset: number) => number;
  readonly whole: TestBlock;
}

function delimit({ text, lines, starts, lineAt, whole }: Read, name: string, places: readonly (readonly [number, number])[]): TestBlock {
  const ranges: LineRange[] = [];
  for (const [from, to] of places) {
    const line = lineAt(from);
    if (isComment(lines[line]!)) continue;
    const quote = text[from - 1];
    let statement = line;
    if (quote !== undefined && QUOTES.includes(quote) && text[to] === quote) {
      let before = from - 2;
      while (before >= 0 && /\s/.test(text[before]!)) before -= 1;
      // In a table or a list the name is data, and the test is whatever reads it.
      if (before < 0 || (text[before] !== "(" && !isWord(text[before]))) return whole;
      statement = lineAt(before);
    } else {
      // Part of a longer word or title: another test, which this one's name happens to begin or end like.
      if ((isWord(name[0]) && isWord(text[from - 1])) || (isWord(name.at(-1)) && isWord(text[to]))) continue;
      const left = text.slice(starts[line]!, from).replace(/\\./g, "");
      const inString = [...QUOTES].some((q) => left.split(q).length % 2 === 0);
      if (inString) continue;
    }
    const start = startOf(lines, statement);
    const end = endOf(lines, start, line);
    if (end === null) return whole;
    ranges.push([withAnnotations(lines, start) + 1, end + 1]);
  }
  if (ranges.length === 0) return whole;

  // Places inside one another, or side by side, are one.
  const merged: [number, number][] = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return { text: merged.map(([from, to]) => lines.slice(from - 1, to).join("\n")).join("\n"), ranges: merged, wholeFile: false };
}
