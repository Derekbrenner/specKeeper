import { findSection, parseDocument } from "../documents/index.ts";
import type { Diagnostic, SpecDocument, SpecItem } from "../documents/index.ts";
import type { EditFailureReason } from "./result.ts";

/** Thrown inside the engine and turned into an `EditFailure` at its boundary. Never escapes. */
export class EditError extends Error {
  readonly reason: EditFailureReason;
  readonly id: string | null;
  readonly diagnostics: readonly Diagnostic[];

  constructor(reason: EditFailureReason, message: string, id: string | null = null, diagnostics: readonly Diagnostic[] = []) {
    super(message);
    this.reason = reason;
    this.id = id;
    this.diagnostics = diagnostics;
  }
}

/**
 * A document being edited. Every change is one byte splice followed by a
 * fresh parse, so each step works from spans that are exact for the bytes it
 * edits. Nothing is ever serialized from the parsed form.
 */
export class Draft {
  readonly path: string;
  bytes: Uint8Array;
  doc: SpecDocument;
  /** IDs not to be given out although the document does not show them. */
  readonly reserved: readonly string[];

  constructor(bytes: Uint8Array, path: string, reserved: readonly string[] = []) {
    this.path = path;
    this.reserved = reserved;
    this.bytes = bytes;
    this.doc = parseDocument(bytes, path);
  }

  /** Replaces `remove` bytes at `at` with `insert`. Every other byte is copied as it is. */
  splice(at: number, remove: number, insert: string | Uint8Array): void {
    const added = typeof insert === "string" ? Buffer.from(insert, "utf8") : insert;
    if (remove === 0 && added.length === 0) return;
    const next = new Uint8Array(this.bytes.length - remove + added.length);
    next.set(this.bytes.subarray(0, at), 0);
    next.set(added, at);
    next.set(this.bytes.subarray(at + remove), at + added.length);
    this.bytes = next;
    this.doc = parseDocument(next, this.path);
  }
}

const LF = 0x0a;
const CR = 0x0d;
const isBlankByte = (b: number | undefined): boolean => b === 0x20 || b === 0x09;

/** The nearest line terminator before `at`; null when there is none. */
export function eolBefore(bytes: Uint8Array, at: number): string | null {
  for (let i = Math.min(at, bytes.length) - 1; i >= 0; i -= 1) {
    if (bytes[i] === LF) return i > 0 && bytes[i - 1] === CR ? "\r\n" : "\n";
    if (bytes[i] === CR) return "\r";
  }
  return null;
}

/** True when `at` is the start of a line. */
function atLineStart(bytes: Uint8Array, at: number): boolean {
  return at === 0 || bytes[at - 1] === LF || bytes[at - 1] === CR;
}

/** True when the line before the one starting at `at` is blank, or there is none. */
function previousLineBlank(bytes: Uint8Array, at: number): boolean {
  if (at === 0) return true;
  let i = at - 1;
  if (bytes[i] === LF) {
    i -= 1;
    if (i >= 0 && bytes[i] === CR) i -= 1;
  } else if (bytes[i] === CR) {
    i -= 1;
  } else {
    return false;
  }
  for (; i >= 0 && bytes[i] !== LF && bytes[i] !== CR; i -= 1) {
    if (!isBlankByte(bytes[i])) return false;
  }
  return true;
}

/** True when the line starting at `at` is blank, or `at` is the end of the file. */
function lineBlank(bytes: Uint8Array, at: number): boolean {
  for (let i = at; i < bytes.length && bytes[i] !== LF && bytes[i] !== CR; i += 1) {
    if (!isBlankByte(bytes[i])) return false;
  }
  return true;
}

interface Line {
  readonly content: string | Uint8Array;
  /** The line's terminator; null copies the terminator of the line before the insertion point. */
  readonly eol: string | null;
}

/**
 * Inserts whole lines at `at`, which is the start of a line or the end of the
 * file. When the file ends without a line terminator, the unterminated last
 * line is terminated first and the last inserted line is left unterminated,
 * so the file still ends the way it did.
 */
function insertLines(draft: Draft, at: number, lines: readonly Line[]): void {
  const bytes = draft.bytes;
  const context = eolBefore(bytes, at) ?? draft.doc.lineEnding;
  const open = !atLineStart(bytes, at);
  if (open && at !== bytes.length) throw new EditError("unexpected-result", `byte ${at} is not the start of a line`);
  const parts: Uint8Array[] = [];
  const push = (s: string | Uint8Array): void => void parts.push(typeof s === "string" ? Buffer.from(s, "utf8") : s);
  if (open) push(context);
  lines.forEach((line, i) => {
    push(line.content);
    if (!(open && i === lines.length - 1)) push(line.eol ?? context);
  });
  draft.splice(at, 0, Buffer.concat(parts));
}

// ---------------------------------------------------------------------------
// List items
// ---------------------------------------------------------------------------

export type ItemRole = "requirements" | "examples" | "history";

const SECTION_NAMES: Readonly<Record<ItemRole, string>> = {
  requirements: "Requirements",
  examples: "Examples",
  history: "History",
};

/** How an item's first line starts. */
export interface ItemStyle {
  readonly indent: string;
  readonly bullet: string;
  readonly gap: string;
}

const DEFAULT_STYLE: ItemStyle = { indent: "", bullet: "-", gap: " " };
const ORDERED = /^(\d+)([.)])$/;

/** The list marker for the first item of a list: ordered lists start at 1. */
function firstBullet(bullet: string): string {
  const m = ORDERED.exec(bullet);
  return m ? `1${m[2]!}` : bullet;
}

/** The list marker for an item placed after one with `bullet`: an ordered list counts on by one. */
function nextBullet(bullet: string): string {
  const m = ORDERED.exec(bullet);
  return m ? `${Number(m[1]) + 1}${m[2]!}` : bullet;
}

export function ownStyle(item: SpecItem): ItemStyle {
  return { indent: item.indent, bullet: firstBullet(item.bullet), gap: item.bulletGap === "" ? " " : item.bulletGap };
}

function itemsIn(doc: SpecDocument, role: ItemRole): readonly SpecItem[] {
  return role === "requirements" ? doc.rules : role === "examples" ? doc.examples : doc.history;
}

export interface NewItem {
  /** Everything after the list marker and its gap, without the final line terminator. */
  readonly body: string | Uint8Array;
  /** For a moved item: the style it had, used when the destination holds no item to copy from. */
  readonly own: ItemStyle | null;
}

/**
 * Places one item at the end of a section's items (APP-02).
 *
 * - After the section's last item, copying that item's indentation, list
 *   marker, gap and line ending. In an ordered list the number is the
 *   preceding item's plus one.
 * - In a section with no items, after its last nonblank line (directly under
 *   the heading when it is empty). A moved item keeps its own list marker; a
 *   new one copies the last item of the nearest other list (Examples for a
 *   rule, Requirements for an example, then History), else `- `. Ordered
 *   markers start at 1. The line ending is that of the line above.
 * - When the section is missing it is created with the item in it; see
 *   `createSection`.
 */
export function appendItem(draft: Draft, role: ItemRole, item: NewItem): void {
  const doc = draft.doc;
  const previous = itemsIn(doc, role).at(-1);
  if (previous) {
    const gap = previous.bulletGap === "" ? " " : previous.bulletGap;
    const head = previous.indent + nextBullet(previous.bullet) + gap;
    insertLines(draft, previous.span.end, [
      { content: concat(head, item.body), eol: previous.lineEnding === "" ? null : previous.lineEnding },
    ]);
    return;
  }
  const style = item.own ?? siblingStyle(doc, role);
  const line: Line = { content: concat(style.indent + style.bullet + style.gap, item.body), eol: null };
  const section = findSection(doc, role);
  if (section) insertLines(draft, section.contentEnd, [line]);
  else createSection(draft, role, line);
}

function siblingStyle(doc: SpecDocument, role: ItemRole): ItemStyle {
  const order: ItemRole[] =
    role === "requirements" ? ["examples", "history"] : role === "examples" ? ["requirements", "history"] : ["requirements", "examples"];
  for (const other of order) {
    const last = itemsIn(doc, other).at(-1);
    if (last) return ownStyle(last);
  }
  return DEFAULT_STYLE;
}

/**
 * Creates a missing section as `## Name` with one item under it, a blank line
 * before the heading and one after the section when text follows.
 *
 * - History goes at the end of the document.
 * - Requirements goes after Intent; without Intent, before Examples, else
 *   before History, else at the end of the document.
 * - Examples goes after Requirements; without Requirements, before History,
 *   else at the end of the document.
 */
function createSection(draft: Draft, role: ItemRole, item: Line): void {
  const doc = draft.doc;
  const bytes = draft.bytes;
  const after = (r: "intent" | "requirements"): number | null => findSection(doc, r)?.contentEnd ?? null;
  const before = (r: "examples" | "history"): number | null => findSection(doc, r)?.span.start ?? null;
  let at: number | null = null;
  if (role === "requirements") at = after("intent") ?? before("examples") ?? before("history");
  else if (role === "examples") at = after("requirements") ?? before("history");
  at ??= bytes.length;

  const blank: Line = { content: "", eol: null };
  const lines: Line[] = [];
  if (!atLineStart(bytes, at) || !previousLineBlank(bytes, at)) lines.push(blank);
  lines.push({ content: `## ${SECTION_NAMES[role]}`, eol: null }, item);
  if (at < bytes.length && !lineBlank(bytes, at)) lines.push(blank);
  insertLines(draft, at, lines);
}

function concat(head: string, body: string | Uint8Array): Uint8Array {
  return Buffer.concat([Buffer.from(head, "utf8"), typeof body === "string" ? Buffer.from(body, "utf8") : body]);
}

// ---------------------------------------------------------------------------
// Prose sections
// ---------------------------------------------------------------------------

/** The body as it is written: no blank lines at either end, no trailing blanks before the end, the document's line ending. */
export function sectionBody(body: string, eol: string): string {
  return body
    .replace(/\r\n?|\u2028|\u2029/g, "\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .replace(/\s+$/, "")
    .replace(/\n/g, eol);
}

/**
 * Writes the body of the `##` section called `name`, adds the section when
 * there is none, or takes it out when `body` is null. Returns whether any
 * byte changed. Only the section's own bytes are replaced: everything before
 * its heading and from the next `##` heading on is copied as it is.
 *
 * - Intent keeps its text directly under the heading, as a created document
 *   has it; any other section gets a blank line after its heading.
 * - A new section goes before History, else at the end of the document, with
 *   a blank line before its heading.
 */
export function writeSection(draft: Draft, name: string, body: string | null): boolean {
  const doc = draft.doc;
  const before = draft.bytes;
  const named = doc.sections.filter((s) => s.name === name);
  if (named.length > 1) throw new EditError("not-writable", `the document has ${named.length} sections called "${name}"; merge them by hand first`);
  const section = named[0];
  const eol = doc.lineEnding;
  if (section === undefined) {
    if (body === null) return false;
    const history = findSection(doc, "history");
    const at = history?.span.start ?? before.length;
    const text = sectionBody(body, eol);
    let lead = "";
    if (!atLineStart(before, at)) lead += eol;
    if (!(atLineStart(before, at) && previousLineBlank(before, at))) lead += eol;
    const follows = at < before.length;
    draft.splice(at, 0, `${lead}## ${name}${eol}${text === "" ? "" : `${eol}${text}${eol}`}${follows ? eol : ""}`);
    return true;
  }
  if (body === null) {
    draft.splice(section.span.start, section.span.end - section.span.start, "");
    return true;
  }
  const text = sectionBody(body, eol);
  const follows = section.span.end < before.length;
  const gap = section.role === "intent" ? "" : eol;
  const next = text === "" ? (follows ? eol : "") : `${gap}${text}${eol}${follows ? eol : ""}`;
  const from = section.headingSpan.end;
  const old = Buffer.from(before.subarray(from, section.span.end)).toString("utf8");
  // A heading on the file's last line has no line ending yet.
  const open = !atLineStart(before, from) && from === before.length && next !== "";
  const written = `${open ? eol : ""}${next}`;
  if (old === written) return false;
  draft.splice(from, section.span.end - from, written);
  return true;
}
