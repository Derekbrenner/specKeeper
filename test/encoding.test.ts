import assert from "node:assert/strict";
import { test } from "node:test";
import { SourceText, findInvalidUtf8, findRule, findSection, parseDocument, sliceBytes } from "../src/documents/index.ts";
import { assertSpansExact, codes, slice, text, utf8 } from "./helpers.ts";

// Emoji outside the BMP (4 bytes, 2 UTF-16 units), a ZWJ family, a combining
// acute accent (e + U+0301), CJK (3 bytes) and Latin-1 (2 bytes), all in CRLF.
const CRLF_DOC = [
  "---",
  "schema: 1",
  "id: combat.weapons",
  "kind: behavior",
  "status: accepted",
  "title: \"Weapons 🔫 cafe\u0301\"",
  "owner: 山田 # unknown field",
  "---",
  "",
  "## Intent",
  "Make timing predictable 🎯 for the cafe\u0301 crowd.",
  "",
  "## Requirements",
  "<!-- 🚀 keep -->",
  "- [HIT-01] A miss 💥 deals no damage — ever.",
  "- [LASER-01] {observed} Le laser touche\u0301 👨‍👩‍👧 applique ses dégâts.",
  "  Second line 日本語.",
  "",
  "## Examples",
  "- [HIT-01] Given a miss 🙈, health stays ½ full.",
  "- [LASER-01] Given a hit on tick 42 ✅.",
  "",
  "## Notes 📝",
  "Custom section é.",
  "",
].join("\r\n");

test("a CRLF file with emoji and combining characters parses with exact byte spans", () => {
  const bytes = utf8(CRLF_DOC);
  const doc = parseDocument(bytes, "specs/crlf.md");
  assert.deepEqual(doc.diagnostics, []);
  assert.equal(doc.lineEnding, "\r\n");
  assert.equal(doc.endsWithNewline, true);
  assert.equal(doc.meta?.title, "Weapons 🔫 cafe\u0301");
  assert.equal((doc.meta as Record<string, unknown>)["owner"], "山田");
  assertSpansExact(doc);

  const hit = findRule(doc, "HIT-01")!;
  assert.equal(slice(doc, hit.span), "- [HIT-01] A miss 💥 deals no damage — ever.\r\n");
  assert.equal(hit.lineEnding, "\r\n");
  assert.equal(hit.text, "A miss 💥 deals no damage — ever.");

  const laser = findRule(doc, "LASER-01")!;
  assert.equal(laser.label, "observed");
  assert.equal(
    slice(doc, laser.span),
    "- [LASER-01] {observed} Le laser touche\u0301 👨‍👩‍👧 applique ses dégâts.\r\n  Second line 日本語.\r\n",
  );
  assert.equal(laser.text, "Le laser touche\u0301 👨‍👩‍👧 applique ses dégâts.\r\n  Second line 日本語.");
  assert.equal(slice(doc, laser.marker!.span), "{observed}");

  // Byte offsets, not UTF-16 offsets: they differ after the first emoji.
  const index = CRLF_DOC.indexOf("- [LASER-01] {observed}");
  assert.equal(laser.span.start, Buffer.byteLength(CRLF_DOC.slice(0, index)));
  assert.notEqual(laser.span.start, index);

  const notes = doc.sections.at(-1)!;
  assert.equal(notes.name, "Notes 📝");
  assert.equal(notes.role, "other");
  assert.equal(slice(doc, notes.span), "## Notes 📝\r\nCustom section é.\r\n");
  assert.equal(slice(doc, findSection(doc, "requirements")!.headingSpan), "## Requirements\r\n");
});

test("re-slicing the spans reproduces the original bytes", () => {
  const bytes = utf8(CRLF_DOC);
  const doc = parseDocument(bytes, "specs/crlf.md");

  // Front matter, the gap before the first section, then the sections.
  const first = doc.sections[0]!;
  const parts = [
    sliceBytes(bytes, { start: 0, end: doc.frontMatter!.span.end }),
    sliceBytes(bytes, { start: doc.frontMatter!.span.end, end: first.span.start }),
    ...doc.sections.map((s) => sliceBytes(bytes, s.span)),
  ];
  assert.ok(Buffer.concat(parts).equals(Buffer.from(bytes)));

  // Within Requirements: heading, what lies between items, and the items.
  const req = findSection(doc, "requirements")!;
  const pieces: Uint8Array[] = [sliceBytes(bytes, req.headingSpan)];
  let at = req.headingSpan.end;
  for (const item of req.items) {
    pieces.push(sliceBytes(bytes, { start: at, end: item.span.start }), sliceBytes(bytes, item.span));
    at = item.span.end;
  }
  pieces.push(sliceBytes(bytes, { start: at, end: req.span.end }));
  assert.ok(Buffer.concat(pieces).equals(Buffer.from(sliceBytes(bytes, req.span))));
  assert.equal(text(sliceBytes(bytes, { start: req.headingSpan.end, end: req.items[0]!.span.start })), "<!-- 🚀 keep -->\r\n");
});

test("replacing one rule's bytes leaves every other byte, CRLF included, untouched", () => {
  const bytes = utf8(CRLF_DOC);
  const doc = parseDocument(bytes, "specs/crlf.md");
  const hit = findRule(doc, "HIT-01")!;
  const edited = Buffer.concat([
    bytes.subarray(0, hit.textSpan.start),
    utf8("A miss deals no damage 🛡️."),
    bytes.subarray(hit.textSpan.end),
  ]);
  assert.equal(text(edited), CRLF_DOC.replace("A miss 💥 deals no damage — ever.", "A miss deals no damage 🛡️."));
  const again = parseDocument(edited, "specs/crlf.md");
  assert.deepEqual(again.diagnostics, []);
  assert.equal(findRule(again, "HIT-01")!.lineEnding, "\r\n");
  assertSpansExact(again);
});

test("a byte order mark, a missing final newline and mixed line endings keep spans exact", () => {
  const content = "\uFEFF---\nschema: 1\nid: a.b\nkind: decision\nstatus: draft\ntitle: T\n---\r\n## Requirements\r\n* [A-01] One 🙂\n* [A-02] {retired} Two";
  const doc = parseDocument(utf8(content), "specs/bom.md");
  assert.equal(doc.hasBom, true);
  assert.equal(doc.endsWithNewline, false);
  assert.equal(doc.frontMatter!.span.start, 3);
  assert.deepEqual(codes(doc.diagnostics), ["missing-example", "archived-outside-history"]);
  assertSpansExact(doc);
  const [one, two] = doc.rules;
  assert.equal(one!.lineEnding, "\n");
  assert.equal(one!.bullet, "*");
  assert.equal(two!.lineEnding, "");
  assert.equal(slice(doc, two!.span), "* [A-02] {retired} Two");
  assert.equal(two!.span.end, doc.bytes.length);
});

test("SourceText maps UTF-16 indexes to UTF-8 bytes and lines", () => {
  const src = SourceText.fromString("a\r\né🙂\nz");
  assert.equal(src.byte(3), 3); // é
  assert.equal(src.byte(4), 5); // 🙂 high surrogate
  assert.equal(src.byte(6), 9); // \n after the emoji
  assert.equal(src.indexOfByte(9), 6);
  assert.equal(src.indexOfByte(5), 4);
  assert.equal(src.indexOfByte(7), 4); // inside the emoji rounds down
  assert.deepEqual(src.position(4), { line: 2, column: 2 });
  assert.deepEqual(src.positionOfByte(10), { line: 3, column: 1 });
  assert.deepEqual(src.lineEnd(0), { contentEnd: 1, end: 3, eol: "\r\n" });
  assert.deepEqual(src.lineEnd(7), { contentEnd: 8, end: 8, eol: "" });
  assert.equal(src.slice({ start: 3, end: 9 }), "é🙂");
});

test("invalid UTF-8 is reported with its line and the file is never written", () => {
  assert.equal(findInvalidUtf8(utf8("ok 🙂 é")), -1);
  assert.equal(findInvalidUtf8(Uint8Array.of(0x61, 0xc3)), 1); // truncated
  assert.equal(findInvalidUtf8(Uint8Array.of(0xed, 0xa0, 0x80)), 0); // surrogate
  assert.equal(findInvalidUtf8(Uint8Array.of(0xc0, 0xaf)), 0); // overlong
  const bytes = Buffer.concat([utf8("---\nschema: 1\ntitle: "), Uint8Array.of(0xff), utf8("\n---\n")]);
  const doc = parseDocument(bytes, "specs/latin1.md");
  assert.deepEqual(doc.diagnostics.map((d) => [d.code, d.line, d.column, d.blocksWrites]), [["invalid-utf8", 3, 8, true]]);
  assert.equal(doc.writable, false);
  assert.equal(doc.source, null);
});
