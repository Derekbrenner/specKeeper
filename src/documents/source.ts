/**
 * Source text with exact position bookkeeping.
 *
 * Everything outside this file that talks about a position in a spec file uses
 * a {@link Span}: a half-open range of UTF-8 byte offsets into the original
 * file bytes. JavaScript strings index by UTF-16 code unit, so parsers work on
 * the decoded string and translate through {@link SourceText} before a
 * position leaves the documents module.
 */

/** Half-open range `[start, end)` of UTF-8 byte offsets into the original file. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** 1-based line and 1-based column (in UTF-16 code units) for diagnostics. */
export interface Position {
  readonly line: number;
  readonly column: number;
}

/** A line terminator as it appears in the file. `""` means end of file without one. */
export type LineEnding = "\n" | "\r\n" | "\r" | "";

export interface LineEnd {
  /** UTF-16 index just after the last character of the line's content. */
  readonly contentEnd: number;
  /** UTF-16 index just after the line terminator. */
  readonly end: number;
  readonly eol: LineEnding;
}

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Returns the byte offset of the first invalid UTF-8 sequence, or -1 when valid. */
export function findInvalidUtf8(bytes: Uint8Array): number {
  const n = bytes.length;
  let i = 0;
  while (i < n) {
    const b = bytes[i]!;
    if (b < 0x80) {
      i += 1;
      continue;
    }
    let need: number;
    let min: number;
    let cp: number;
    if (b >= 0xc2 && b <= 0xdf) {
      need = 1;
      min = 0x80;
      cp = b & 0x1f;
    } else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      min = 0x800;
      cp = b & 0x0f;
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      min = 0x10000;
      cp = b & 0x07;
    } else {
      return i;
    }
    if (i + need >= n) return i;
    for (let k = 1; k <= need; k++) {
      const c = bytes[i + k]!;
      if ((c & 0xc0) !== 0x80) return i;
      cp = (cp << 6) | (c & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return i;
    i += need + 1;
  }
  return -1;
}

export class SourceText {
  readonly bytes: Uint8Array;
  /** The decoded file. A leading byte order mark is kept as U+FEFF. */
  readonly text: string;
  /** byteAt[i] is the UTF-8 byte offset of UTF-16 index i; length is text.length + 1. */
  private readonly byteAt: Uint32Array;
  /** UTF-16 index of the first character of each line. */
  private readonly lineStarts: number[];

  private constructor(bytes: Uint8Array, text: string) {
    this.bytes = bytes;
    this.text = text;
    const byteAt = new Uint32Array(text.length + 1);
    const lineStarts = [0];
    let b = 0;
    for (let i = 0; i < text.length; i++) {
      byteAt[i] = b;
      const c = text.charCodeAt(i);
      if (c < 0x80) {
        b += 1;
        if (c === 0x0a) lineStarts.push(i + 1);
        else if (c === 0x0d && text.charCodeAt(i + 1) !== 0x0a) lineStarts.push(i + 1);
      } else if (c < 0x800) {
        b += 2;
      } else if (c >= 0xd800 && c <= 0xdbff) {
        // Surrogate pair: four bytes. The low surrogate maps to the same start.
        byteAt[i + 1] = b;
        i += 1;
        b += 4;
      } else {
        b += 3;
      }
    }
    byteAt[text.length] = b;
    this.byteAt = byteAt;
    this.lineStarts = lineStarts;
  }

  /**
   * Decodes file bytes. Returns the byte offset of the first invalid sequence
   * instead when the file is not UTF-8.
   */
  static decode(bytes: Uint8Array): SourceText | { invalidAt: number } {
    const invalidAt = findInvalidUtf8(bytes);
    if (invalidAt >= 0) return { invalidAt };
    return new SourceText(bytes, UTF8_DECODER.decode(bytes));
  }

  static fromString(text: string): SourceText {
    const decoded = SourceText.decode(new TextEncoder().encode(text));
    if (!(decoded instanceof SourceText)) throw new Error("string holds a lone surrogate");
    return decoded;
  }

  /** UTF-8 byte offset of a UTF-16 index. */
  byte(index: number): number {
    return this.byteAt[Math.max(0, Math.min(index, this.text.length))]!;
  }

  /** Byte span for a UTF-16 index range. */
  span(start: number, end: number): Span {
    return { start: this.byte(start), end: this.byte(end) };
  }

  /** UTF-16 index of a UTF-8 byte offset (rounded down to a character start). */
  indexOfByte(byte: number): number {
    let lo = 0;
    let hi = this.text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.byteAt[mid]! <= byte) lo = mid;
      else hi = mid - 1;
    }
    // Both halves of a surrogate pair map to the same byte; answer with the first.
    const c = this.text.charCodeAt(lo);
    return c >= 0xdc00 && c <= 0xdfff ? lo - 1 : lo;
  }

  /** Line and column of a UTF-16 index. */
  position(index: number): Position {
    const starts = this.lineStarts;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: index - starts[lo]! + 1 };
  }

  /** Line and column of a UTF-8 byte offset. */
  positionOfByte(byte: number): Position {
    return this.position(this.indexOfByte(byte));
  }

  get lineCount(): number {
    return this.lineStarts.length;
  }

  /** UTF-16 index of the start of the line containing `index`. */
  lineStart(index: number): number {
    return this.lineStarts[this.position(index).line - 1]!;
  }

  /** Where the line containing `index` ends, and with which terminator. */
  lineEnd(index: number): LineEnd {
    const text = this.text;
    let i = index;
    while (i < text.length) {
      const c = text.charCodeAt(i);
      if (c === 0x0a) return { contentEnd: i, end: i + 1, eol: "\n" };
      if (c === 0x0d) {
        if (text.charCodeAt(i + 1) === 0x0a) return { contentEnd: i, end: i + 2, eol: "\r\n" };
        return { contentEnd: i, end: i + 1, eol: "\r" };
      }
      i += 1;
    }
    return { contentEnd: i, end: i, eol: "" };
  }

  /** The decoded text of a byte span. */
  slice(span: Span): string {
    return this.text.slice(this.indexOfByte(span.start), this.indexOfByte(span.end));
  }
}

/** The original bytes of a span. */
export function sliceBytes(bytes: Uint8Array, span: Span): Uint8Array {
  return bytes.subarray(span.start, span.end);
}
