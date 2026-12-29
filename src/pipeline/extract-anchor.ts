/**
 * EXPERIMENTAL, for `speckeeper extract`. The mechanical half of tying a
 * claim to the prose it came from: which parts of a document are prose, where
 * a quoted span is in them (line, bytes, and for a table the row and cell),
 * and how much of the prose the claims of a run reach. Pure: no model has a
 * say in any of it.
 *
 * Offsets inside this file are UTF-16 indexes into the document's text; what
 * leaves it is lines and UTF-8 byte ranges, as everywhere else.
 */
import type { SpecDocument } from "../documents/index.ts";

/** A part of a document a person wrote as prose: every section but Requirements, Examples and History. */
export interface ProseSection {
  /** The heading text; "(before the first section)" for text above it. */
  readonly name: string;
  /** 1-based, inclusive, the heading line included. */
  readonly firstLine: number;
  readonly lastLine: number;
  readonly start: number;
  readonly end: number;
  /** The section's lines, without trailing blank ones. */
  readonly text: string;
}

interface Line {
  readonly section: string;
  readonly line: number;
  readonly start: number;
  /** After the last character, line ending excluded. */
  readonly end: number;
  readonly text: string;
}

export const PREAMBLE = "(before the first section)";

/** The prose of a document, in file order. Empty for a file that is not UTF-8. */
export function proseSections(doc: SpecDocument): ProseSection[] {
  const source = doc.source;
  if (source === null) return [];
  const make = (name: string, from: number, to: number): ProseSection[] => {
    const raw = source.text.slice(from, to);
    const lead = /^(?:[ \t]*(?:\r\n|\r|\n))*/.exec(raw)![0].length;
    const text = raw.slice(lead).replace(/\s+$/, "");
    if (text === "") return [];
    const start = from + lead;
    const firstLine = source.position(start).line;
    return [{ name, firstLine, lastLine: firstLine + text.split(/\r\n|\r|\n/).length - 1, start, end: start + text.length, text }];
  };
  const bodyStart = doc.frontMatter ? source.indexOfByte(doc.frontMatter.span.end) : 0;
  const firstSection = doc.sections[0] ? source.indexOfByte(doc.sections[0].span.start) : source.text.length;
  return [
    ...make(PREAMBLE, bodyStart, firstSection),
    ...doc.sections.flatMap((s) => (s.role === "intent" || s.role === "other" ? make(s.name, source.indexOfByte(s.span.start), source.indexOfByte(s.span.end)) : [])),
  ];
}

function linesOf(section: ProseSection): Line[] {
  const out: Line[] = [];
  const pattern = /\r\n|\r|\n/g;
  let at = 0;
  let number = section.firstLine;
  for (;;) {
    const m = pattern.exec(section.text);
    const end = m ? m.index : section.text.length;
    out.push({ section: section.name, line: number++, start: section.start + at, end: section.start + end, text: section.text.slice(at, end) });
    if (!m) return out;
    at = m.index + m[0].length;
  }
}

const TABLE_LINE = /^\s*\|/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;

interface Cell {
  readonly start: number;
  readonly end: number;
  /** Trimmed. */
  readonly text: string;
  readonly textStart: number;
}

/** The cells of a table line, with where each is. `\|` does not divide. */
function cellsOf(line: Line): Cell[] {
  const bars: number[] = [];
  for (let i = 0; i < line.text.length; i++) {
    if (line.text[i] === "\\") i += 1;
    else if (line.text[i] === "|") bars.push(i);
  }
  const edges = [...bars];
  // A row may end without a bar.
  if (line.text.slice((bars.at(-1) ?? -1) + 1).trim() !== "") edges.push(line.text.length);
  const cells: Cell[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const [from, to] = [edges[i]! + 1, edges[i + 1]!];
    const raw = line.text.slice(from, to);
    const lead = raw.length - raw.trimStart().length;
    cells.push({ start: line.start + from, end: line.start + to, text: raw.trim(), textStart: line.start + from + lead });
  }
  return cells;
}

/** What a prose line is, read top to bottom. */
type LineKind = "blank" | "heading" | "fence" | "diagram" | "table-header" | "table-separator" | "table-row" | "text";

function classify(lines: readonly Line[]): LineKind[] {
  const kinds: LineKind[] = [];
  let fence: string | null = null;
  lines.forEach((l, i) => {
    const opened = FENCE.exec(l.text)?.[1] ?? null;
    if (fence !== null) {
      const closes = opened !== null && opened[0] === fence[0] && opened.length >= fence.length;
      if (closes) fence = null;
      kinds.push(closes ? "fence" : l.text.trim() === "" ? "blank" : "diagram");
    } else if (opened !== null) {
      fence = opened;
      kinds.push("fence");
    } else if (l.text.trim() === "") kinds.push("blank");
    else if (HEADING.test(l.text)) kinds.push("heading");
    else if (TABLE_LINE.test(l.text)) {
      const next = lines[i + 1];
      if (TABLE_SEPARATOR.test(l.text) && kinds[i - 1] === "table-header") kinds.push("table-separator");
      else if (next !== undefined && next.section === l.section && TABLE_LINE.test(next.text) && TABLE_SEPARATOR.test(next.text) && kinds[i - 1] !== "table-row" && kinds[i - 1] !== "table-separator") kinds.push("table-header");
      else kinds.push("table-row");
    } else kinds.push("text");
  });
  return kinds;
}

/** One piece of prose that can carry a claim: a sentence, a table row or a line of a diagram. */
export interface ProseUnit {
  readonly kind: "sentence" | "table-row" | "diagram-line";
  readonly section: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const SENTENCE_END = /[.!?][)"'*_`\]]*\s+(?=[\p{Lu}\p{N}`*\[("'])/gu;

/**
 * The prose cut into units, for coverage. Headings, table headers, fence
 * marks and lines without a letter or digit are not units. Sentences are cut
 * at a full stop followed by a capital, which is rough and good enough to
 * count with.
 */
export function proseUnits(sections: readonly ProseSection[]): ProseUnit[] {
  const units: ProseUnit[] = [];
  for (const section of sections) {
    const lines = linesOf(section);
    const kinds = classify(lines);
    lines.forEach((l, i) => {
      const kind = kinds[i]!;
      const add = (unit: ProseUnit["kind"], from: number, to: number): void => {
        const raw = l.text.slice(from, to);
        const text = raw.trim();
        // An arrow or a single letter in a diagram says nothing.
        if (!(unit === "diagram-line" ? /[\p{L}\p{N}]{3}/u : /[\p{L}\p{N}]/u).test(text)) return;
        // A bold lead-in such as `**Loading.**` names what follows and says nothing itself.
        if (unit === "sentence" && /^(\*\*|__)[^*_]+\1$/.test(text)) return;
        const lead = raw.length - raw.trimStart().length;
        units.push({ kind: unit, section: l.section, line: l.line, start: l.start + from + lead, end: l.start + from + lead + text.length, text });
      };
      if (kind === "table-row") add("table-row", 0, l.text.length);
      else if (kind === "diagram") add("diagram-line", 0, l.text.length);
      else if (kind === "text") {
        const base = BULLET.exec(l.text)?.[0].length ?? 0;
        let from = base;
        for (const m of l.text.slice(base).matchAll(SENTENCE_END)) {
          const end = base + m.index + m[0].trimEnd().length;
          add("sentence", from, end);
          from = end;
        }
        add("sentence", from, l.text.length);
      }
    });
  }
  return units;
}

/** Where in a table a span is. */
export interface TableAnchor {
  /** 1-based among the rows below the header; the row's own position when the table has no header. */
  readonly row: number;
  /** The text of the row's first cell, which usually names it. */
  readonly rowLabel: string;
  /** The header of the cell the span is in; null when it spans the row or the table has no header. */
  readonly column: string | null;
  /** 1-based; null when the span is not in one cell. */
  readonly columnIndex: number | null;
  /** The cell's text, when the span is in one cell. */
  readonly cell: string | null;
  readonly cellBytes: readonly [number, number] | null;
  readonly headers: readonly string[];
}

/** A span of the document found where a claim says it is. */
export interface Anchor {
  readonly section: string;
  /** 1-based line of the span's first character, and of its last. */
  readonly line: number;
  readonly endLine: number;
  /** 1-based column of the first character, in UTF-16 units as editors count. */
  readonly column: number;
  /** UTF-8 byte offsets in the file, end exclusive. */
  readonly bytes: readonly [number, number];
  /** UTF-16 offsets in the file's text, end exclusive. */
  readonly start: number;
  readonly end: number;
  /** How many times the text is in the prose. More than one, and the line decided. */
  readonly occurrences: number;
  /** `exact`: as given. `trimmed`: found after white space, a list mark or a line number in front was dropped. */
  readonly match: "exact" | "trimmed";
  readonly table: TableAnchor | null;
}

const plain = (s: string): string => s.replace(/[*_`]/g, "").trim().toLowerCase();

/**
 * Finds `text` in the prose, verbatim. With several occurrences the one on
 * `line` wins, else the nearest. Null when it is not there: nothing is
 * matched loosely, because an anchor that points at other words is worse than
 * none.
 */
export function anchorSpan(doc: SpecDocument, sections: readonly ProseSection[], text: string, line: number, column: string | null = null): Anchor | null {
  const source = doc.source;
  if (source === null) return null;
  const trimmed = text.trim();
  const variants: [string, Anchor["match"]][] = [
    [text, "exact"],
    [trimmed, "trimmed"],
    [trimmed.replace(/^\d+\|\s?/, "").trim(), "trimmed"],
    [trimmed.replace(BULLET, "").trim(), "trimmed"],
  ];
  for (const [needle, match] of variants) {
    if (needle === "") continue;
    const found: { at: number; section: ProseSection }[] = [];
    for (const section of sections) {
      for (let at = section.text.indexOf(needle); at >= 0; at = section.text.indexOf(needle, at + 1)) found.push({ at: section.start + at, section });
    }
    if (found.length === 0) continue;
    const distance = (f: { at: number }): number => Math.abs(source.position(f.at).line - line);
    const best = found.reduce((a, b) => (distance(b) < distance(a) ? b : a));
    const [start, end] = [best.at, best.at + needle.length];
    const first = source.position(start);
    const last = source.position(Math.max(start, end - 1));
    const span = source.span(start, end);
    return {
      section: best.section.name,
      line: first.line,
      endLine: last.line,
      column: first.column,
      bytes: [span.start, span.end],
      start,
      end,
      occurrences: found.length,
      match,
      table: first.line === last.line ? tableAt(doc, best.section, first.line, start, end, column) : null,
    };
  }
  return null;
}

function tableAt(doc: SpecDocument, section: ProseSection, line: number, start: number, end: number, column: string | null): TableAnchor | null {
  const lines = linesOf(section);
  const kinds = classify(lines);
  const at = lines.findIndex((l) => l.line === line);
  if (at < 0 || (kinds[at] !== "table-row" && kinds[at] !== "table-header")) return null;
  let top = at;
  while (top > 0 && kinds[top] !== "table-header" && kinds[top - 1]!.startsWith("table-")) top -= 1;
  const header = kinds[top] === "table-header" ? cellsOf(lines[top]!) : null;
  const cells = cellsOf(lines[at]!);
  const headers = header?.map((c) => c.text) ?? [];
  const touched = cells.flatMap((c, i) => (start < c.end && end > c.start ? [i] : []));
  const named = column === null ? -1 : headers.findIndex((h) => plain(h) === plain(column));
  const index = touched.length === 1 ? touched[0]! : named >= 0 && named < cells.length ? named : null;
  const cell = index === null ? null : cells[index]!;
  const span = cell === null ? null : doc.source!.span(cell.textStart, cell.textStart + cell.text.length);
  return {
    row: kinds[at] === "table-header" ? 0 : at - top - (header ? 1 : -1),
    rowLabel: cells[0]?.text ?? "",
    column: index === null ? null : (headers[index] ?? null),
    columnIndex: index === null ? null : index + 1,
    cell: cell?.text ?? null,
    cellBytes: span === null ? null : [span.start, span.end],
    headers,
  };
}

/** How much of the prose the claims of a run reach. */
export interface Coverage {
  /** Sentences, table rows and diagram lines in the prose. */
  readonly units: number;
  /** Units at least one anchored claim overlaps, checkable or not. */
  readonly anchored: number;
  /** Units at least one anchored, checkable claim overlaps. */
  readonly anchoredCheckable: number;
  /** The same in UTF-8 bytes of unit text. */
  readonly bytes: number;
  readonly anchoredBytes: number;
  /** Units no claim reaches, in file order: what the model judged to say nothing, or missed. */
  readonly uncovered: readonly { readonly section: string; readonly line: number; readonly kind: ProseUnit["kind"]; readonly text: string }[];
}

export function coverageOf(doc: SpecDocument, units: readonly ProseUnit[], claims: readonly { readonly start: number; readonly end: number; readonly checkable: boolean }[]): Coverage {
  const size = (u: ProseUnit): number => {
    const span = doc.source!.span(u.start, u.end);
    return span.end - span.start;
  };
  const reached = (u: ProseUnit, only: boolean): boolean => claims.some((c) => (!only || c.checkable) && c.start < u.end && c.end > u.start);
  const anchored = units.filter((u) => reached(u, false));
  return {
    units: units.length,
    anchored: anchored.length,
    anchoredCheckable: units.filter((u) => reached(u, true)).length,
    bytes: units.reduce((n, u) => n + size(u), 0),
    anchoredBytes: anchored.reduce((n, u) => n + size(u), 0),
    uncovered: units.filter((u) => !reached(u, false)).map(({ section, line, kind, text }) => ({ section, line, kind, text })),
  };
}
