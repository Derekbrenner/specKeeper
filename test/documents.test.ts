/**
 * Sub-sections of Requirements as the parser records them (DOC-14), and as
 * the combined view shows them.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildSpecSet, findSection, parseAddress, parseDocument, renderBook, resolveAddress } from "../src/documents/index.ts";
import type { SpecDocument } from "../src/documents/index.ts";
import { findSubSection } from "../src/documents/document.ts";
import type { SubSection } from "../src/documents/document.ts";
import { PROJECT_ROOT, assertSpansExact, parse, slice, spec } from "./helpers.ts";

const PATH = "test/data/subsections/bombs.md";
const bombs = (): SpecDocument => parseDocument(readFileSync(join(PROJECT_ROOT, PATH)), "specs/combat/bombs.md");
const subsections = (doc: SpecDocument): readonly SubSection[] => findSection(doc, "requirements")!.subsections;

const SHAPES_PROSE = "Every shape starts at the bomb's tile and stops at the first wall. No shape reaches\nfurther than the bomb's range.";

test("DOC-14: rules under a level 3 heading belong to that sub-section, with its prose, and rules above the first heading to none", () => {
  const doc = bombs();
  assert.deepEqual(doc.diagnostics.filter((d) => d.severity === "error"), []);
  assertSpansExact(doc);

  // Under `### Blast shapes` stand two sentences and then SHAPE-01 to SHAPE-05.
  const [shapes, fuses] = subsections(doc);
  assert.deepEqual(subsections(doc).map((s) => s.name), ["Blast shapes", "Fuses"]);
  assert.equal(shapes!.prose, SHAPES_PROSE);
  assert.equal(slice(doc, shapes!.proseSpan), `${SHAPES_PROSE}\n`);
  assert.equal(slice(doc, shapes!.headingSpan), "### Blast shapes\n");
  assert.deepEqual(shapes!.items.map((r) => r.id), ["SHAPE-01", "SHAPE-02", "SHAPE-03", "SHAPE-04", "SHAPE-05"]);
  assert.equal(shapes!.line, 15);

  // Rules in file order, each with the sub-section it stands under. BOMB-01, above the first heading, is in none.
  assert.deepEqual(doc.rules.map((r) => [r.id, r.subsection]), [
    ["BOMB-01", null],
    ["SHAPE-01", "Blast shapes"],
    ["SHAPE-02", "Blast shapes"],
    ["SHAPE-03", "Blast shapes"],
    ["SHAPE-04", "Blast shapes"],
    ["SHAPE-05", "Blast shapes"],
    ["FUSE-01", "Fuses"],
  ]);
  assert.deepEqual(findSection(doc, "requirements")!.items, doc.rules);

  // combat.bombs#SHAPE-02 is addressed as before: the sub-section is no part of the address.
  const found = resolveAddress(buildSpecSet([doc]), parseAddress("combat.bombs#SHAPE-02")!);
  assert.ok(found.ok && found.rule !== null);
  assert.equal(found.rule.text, "A line blast reaches only along the way the player faced.");
  assert.equal(found.rule.subsection, "Blast shapes");
  assert.equal(found.rule.label, "confirmed");
  assert.equal(doc.rules.find((r) => r.id === "SHAPE-04")!.label, "observed");
  assert.equal(parseAddress("combat.bombs#Blast shapes"), null);

  // Prose needs no blank line around it, and a comment in it is part of it.
  assert.equal(fuses!.prose, "A fuse decides when a bomb goes off. <!-- kept: no blank line around this prose -->");
  assert.deepEqual(fuses!.items.map((r) => r.id), ["FUSE-01"]);

  // Examples and History stay flat, and so does every other section.
  assert.ok(doc.examples.length === 7 && doc.examples.every((e) => e.subsection === null));
  assert.deepEqual(doc.sections.filter((s) => s.role !== "requirements").map((s) => s.subsections.length), [0, 0, 0]);

  assert.equal(findSubSection(doc, "  blast   SHAPES ")!.name, "Blast shapes");
  assert.equal(findSubSection(doc, "Blasts"), null);
});

test("DOC-14: a sub-section's spans tile Requirements after the rules above the first heading", () => {
  const doc = bombs();
  const section = findSection(doc, "requirements")!;
  const [shapes, fuses] = subsections(doc);
  assert.equal(slice(doc, { start: section.bodySpan.start, end: shapes!.span.start }), "- [BOMB-01] A bomb explodes three seconds after it is placed.\n\n");
  assert.equal(shapes!.span.end, fuses!.span.start);
  assert.equal(fuses!.span.end, section.span.end);
  for (const sub of subsections(doc)) {
    assert.equal(sub.headingSpan.start, sub.span.start);
    assert.ok(sub.proseSpan.start >= sub.headingSpan.end && sub.proseSpan.end <= sub.items[0]!.span.start);
    assert.equal(sub.contentEnd, sub.items.at(-1)!.span.end);
    assert.equal(slice(doc, { start: sub.contentEnd, end: sub.span.end }).trim(), "");
    for (const item of sub.items) assert.ok(item.span.start >= sub.headingSpan.end && item.span.end <= sub.contentEnd);
  }
});

test("DOC-14: sub-sections without prose or without rules, CRLF, and the headings that open none", () => {
  const body = [
    "## Requirements",
    "### Empty",
    "### Prose only",
    "",
    "Nothing yet.",
    "",
    "### Rules only",
    "- [A-01] {observed} One.",
    "#### Deeper",
    "- [A-02] {observed} Two.",
    "```md",
    "### Not a heading",
    "```",
    "",
    "## Examples",
    "### Not a sub-section",
    "- [A-01] e1",
    "",
    "## Notes",
    "### Detail",
    "Text.",
  ].join("\n");
  const doc = parse(spec({ body }));
  assertSpansExact(doc);
  const subs = subsections(doc);
  assert.deepEqual(subs.map((s) => [s.name, s.prose, s.items.map((i) => i.id)]), [
    ["Empty", "", []],
    ["Prose only", "Nothing yet.", []],
    ["Rules only", "", ["A-01", "A-02"]],
  ]);
  // No prose: an empty span directly after the heading. Nothing after the heading: the content ends there.
  assert.deepEqual(subs[0]!.proseSpan, { start: subs[0]!.headingSpan.end, end: subs[0]!.headingSpan.end });
  assert.equal(subs[0]!.contentEnd, subs[0]!.headingSpan.end);
  assert.equal(slice(doc, subs[1]!.proseSpan), "Nothing yet.\n");
  assert.equal(subs[1]!.contentEnd, subs[1]!.proseSpan.end);
  assert.deepEqual(subs[2]!.proseSpan, { start: subs[2]!.headingSpan.end, end: subs[2]!.headingSpan.end });
  // Only one level nests: a deeper heading opens nothing, and the rule under it stays where it was.
  assert.deepEqual(doc.rules.map((r) => r.subsection), ["Rules only", "Rules only"]);
  assert.deepEqual(doc.examples.map((e) => e.subsection), [null]);
  assert.deepEqual(doc.sections.map((s) => s.subsections.length), [3, 0, 0]);

  // The same file with CRLF endings reads the same, and its spans are still exact.
  const crlf = parse(spec({ body }).replace(/\n/g, "\r\n"));
  assertSpansExact(crlf);
  assert.deepEqual(subsections(crlf).map((s) => [s.name, s.prose]), subs.map((s) => [s.name, s.prose]));
  assert.equal(slice(crlf, subsections(crlf)[1]!.proseSpan), "Nothing yet.\r\n");
  assert.equal(slice(crlf, subsections(crlf)[1]!.headingSpan), "### Prose only\r\n");

  // A document without level 3 headings has no sub-sections and every rule in none.
  const flat = parse(spec({ body: "## Requirements\n- [A-01] {observed} One.\n" }));
  assert.deepEqual([subsections(flat), flat.rules.map((r) => r.subsection)], [[], [null]]);
});

test("DOC-14: the combined view puts a sub-section heading one level under Requirements, with its prose and rules in place", () => {
  const book = renderBook(buildSpecSet([bombs()])).markdown;
  assert.ok(
    book.includes(
      [
        "### Requirements",
        "- **combat.bombs#BOMB-01** (confirmed) A bomb explodes three seconds after it is placed.",
        "",
        "#### Blast shapes",
        "",
        SHAPES_PROSE,
        "",
        "- **combat.bombs#SHAPE-01** (confirmed) A cross blast reaches the same distance in four directions.",
      ].join("\n"),
    ),
    book,
  );
  assert.ok(book.includes("- **combat.bombs#SHAPE-05** (observed) A diagonal blast reaches along the four diagonals.\n\n#### Fuses\nA fuse decides when a bomb goes off."));
  assert.equal(/^### (Blast shapes|Fuses)$/m.test(book), false);
  // A sub-section with no rule left is still shown, one level down.
  const empty = renderBook(buildSpecSet([parse(spec({ body: "## Requirements\n\n### Later\n\nNothing yet.\n" }))])).markdown;
  assert.ok(empty.includes("### Requirements\n#### Later\n\nNothing yet.\n"), empty);
});

test("ONT-01: a domain document keeps its rules under Requirements at their addresses, and the combined view shows its Model as written", () => {
  const yaml = ["concepts:", "  bomb:", "    kind: entity", "    name: Bomb", "    state: {fuse: [lit, exploded]}", "    invariants: [game.domain#BOMB-01]"].join("\n");
  const text = [
    "---\nschema: 1\nid: game.domain\nkind: domain\nstatus: draft\ntitle: The game's words\n---\n",
    "## Model\n",
    "```yaml",
    yaml,
    "```\n",
    "## Requirements",
    "- [BOMB-01] {observed} A Bomb explodes once.",
    "",
    "### Fuses",
    "- [FUSE-01] A fuse burns for three seconds.",
    "",
    "## Examples",
    "- [FUSE-01] Lit on tick 0, the bomb explodes on tick 180.",
    "",
  ].join("\n");
  const doc = parse(text, "specs/domain.md");
  assertSpansExact(doc);
  assert.deepEqual(doc.diagnostics.filter((d) => d.severity === "error"), []);
  // The model is read beside the rules: IDs, labels, sub-sections and addresses are what they are in any document.
  assert.deepEqual(doc.rules.map((r) => [r.id, r.label, r.subsection]), [
    ["BOMB-01", "observed", null],
    ["FUSE-01", "confirmed", "Fuses"],
  ]);
  assert.deepEqual(doc.sections.map((s) => [s.name, s.role]), [
    ["Model", "other"],
    ["Requirements", "requirements"],
    ["Examples", "examples"],
  ]);
  assert.deepEqual(doc.model!.concepts.map((c) => [c.slug, c.name, c.invariants.map((i) => i.value)]), [["bomb", "Bomb", ["game.domain#BOMB-01"]]]);
  const set = buildSpecSet([doc]);
  assert.deepEqual(set.diagnostics.filter((d) => d.severity === "error"), []);
  const resolved = resolveAddress(set, parseAddress("game.domain#FUSE-01")!);
  assert.equal(resolved.ok && resolved.rule?.text, "A fuse burns for three seconds.");

  const book = renderBook(set).markdown;
  assert.ok(book.includes(`### Model\n\`\`\`yaml\n${yaml}\n\`\`\`\n`), book);
  assert.ok(book.includes("game.domain · domain · draft · 1 confirmed, 1 observed, 0 disputed"), book);
  assert.ok(book.includes("- **game.domain#BOMB-01** (observed) A Bomb explodes once."), book);
});
