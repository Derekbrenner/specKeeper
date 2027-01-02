import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument, sliceBytes } from "../src/documents/index.ts";
import type { Diagnostic, Span, SpecDocument } from "../src/documents/index.ts";

export const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
export const text = (bytes: Uint8Array): string => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

export const parse = (content: string, path = "specs/test.md"): SpecDocument => parseDocument(utf8(content), path);

export const slice = (doc: SpecDocument, span: Span): string => text(sliceBytes(doc.bytes, span));

export const errors = (diagnostics: readonly Diagnostic[]): Diagnostic[] =>
  diagnostics.filter((d) => d.severity === "error");
export const notes = (diagnostics: readonly Diagnostic[]): Diagnostic[] =>
  diagnostics.filter((d) => d.severity === "note");
export const codes = (diagnostics: readonly Diagnostic[]): string[] => diagnostics.map((d) => d.code);

/** A document with the given front matter overrides and body. */
export function spec(options: { id?: string; status?: string; extra?: string; body: string }): string {
  return [
    "---",
    "schema: 1",
    `id: ${options.id ?? "combat.weapons"}`,
    "kind: behavior",
    `status: ${options.status ?? "draft"}`,
    "title: Weapon resolution",
    ...(options.extra ? [options.extra] : []),
    "---",
    "",
    options.body,
  ].join("\n");
}

/** Markdown files under a directory, as paths relative to the project root. */
export function markdownFiles(relative: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(PROJECT_ROOT, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".md")) found.push(path);
    }
  };
  walk(relative);
  return found.sort();
}

/**
 * Checks that every span the parser reports slices back to what it claims to
 * cover, and that sections tile the body with no gap or overlap.
 */
export function assertSpansExact(doc: SpecDocument): void {
  const all = text(doc.bytes);
  for (const item of [...doc.rules, ...doc.examples, ...doc.history]) {
    const whole = slice(doc, item.span);
    assert.ok(whole.startsWith(item.indent + item.bullet + item.bulletGap), `item starts with its bullet: ${whole}`);
    assert.ok(whole.endsWith(item.lineEnding), "item ends with its line ending");
    assert.equal(slice(doc, item.bulletSpan), item.bullet);
    assert.equal(slice(doc, item.textSpan), item.text);
    assert.ok(!/[\r\n]$/.test(item.text), "text excludes the line ending");
    if (item.id !== null) {
      assert.equal(slice(doc, item.tagSpan!), `[${item.id}]`);
      assert.equal(slice(doc, item.idSpan!), item.id);
    }
    if (item.marker) assert.equal(slice(doc, item.marker.span), `{${item.marker.raw}}`);
    // The pieces in order rebuild the item.
    const rebuilt =
      item.indent +
      item.bullet +
      item.bulletGap +
      (item.tagSpan ? slice(doc, { start: item.tagSpan.start, end: item.textSpan.start }) : "") +
      item.text;
    assert.ok(whole.startsWith(rebuilt), "indent, bullet, tag, marker and text are contiguous");
    assert.equal(whole.slice(rebuilt.length).trim(), "", "only blank space follows the text");
    if (doc.source) {
      assert.equal(doc.source.positionOfByte(item.bulletSpan.start).line, item.line);
    }
  }
  let at: number | null = null;
  for (const section of doc.sections) {
    if (at !== null) assert.equal(section.span.start, at, "sections are contiguous");
    assert.equal(section.headingSpan.start, section.span.start);
    assert.equal(section.headingSpan.end, section.bodySpan.start);
    assert.equal(section.bodySpan.end, section.span.end);
    assert.ok(section.contentEnd >= section.headingSpan.end && section.contentEnd <= section.span.end);
    assert.equal(slice(doc, { start: section.contentEnd, end: section.span.end }).trim(), "");
    assert.match(slice(doc, section.headingSpan), new RegExp(section.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    for (const item of section.items) {
      assert.ok(item.span.start >= section.bodySpan.start && item.span.end <= section.contentEnd);
    }
    at = section.span.end;
  }
  if (at !== null) assert.equal(at, doc.bytes.length, "the last section runs to the end of the file");
  if (doc.frontMatter) {
    assert.match(slice(doc, doc.frontMatter.span), /^---[ \t]*\r?\n[\s\S]*---[ \t]*(\r?\n)?$/);
    for (const [key, field] of doc.frontMatter.fields) assert.equal(slice(doc, field.keySpan), key);
  }
  assert.equal(all.length > 0, true);
}

/** What `check` printed without its advice, which is of no concern to a test about diagnostics. */
export const withoutAdvice = (out: string): string => out.replace(/^advice: .*\n/gm, "");
