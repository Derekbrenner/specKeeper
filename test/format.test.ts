import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeRules,
  allocateLocalId,
  archivedRules,
  buildSpecSet,
  examplesFor,
  findRule,
  findSection,
  formatAddress,
  isBarePrefix,
  nextLocalId,
  parseAddress,
  parseLocalId,
  parseMarker,
  resolveAddress,
} from "../src/documents/index.ts";
import { assertSpansExact, codes, errors, notes, parse, slice, spec } from "./helpers.ts";

const RULES = [
  "## Intent",
  "Make weapon timing predictable.",
  "",
  "## Requirements",
  "- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired.",
  "",
  "## Examples",
  "- [LASER-01] Given a laser hit on tick 42, target health drops on tick 42.",
  "",
].join("\n");

// --- DOC-01 -----------------------------------------------------------------

test("DOC-01: front matter fields are required and checked, with line numbers", () => {
  const doc = parse("---\nschema: 1\nid: Combat\nkind: feature\nstatus: done\ntitle: \"  \"\npaths: src\n---\n");
  assert.deepEqual(
    doc.diagnostics.map((d) => [d.code, d.line]),
    [
      ["invalid-front-matter", 3],
      ["invalid-front-matter", 4],
      ["invalid-front-matter", 5],
      ["invalid-front-matter", 6],
      ["invalid-front-matter", 7],
    ],
  );
  assert.match(doc.diagnostics[0]!.message, /id: must match/);
  assert.match(doc.diagnostics[1]!.message, /kind: must be one of product, domain, behavior, architecture, implementation, decision/);
  assert.equal(doc.meta, null);
  assert.equal(doc.writable, false);

  const missing = parse("---\nschema: 1\nkind: behavior\nstatus: draft\n---\n");
  assert.deepEqual(errors(missing.diagnostics).map((d) => d.message), [
    "front matter: missing required field `id`",
    "front matter: missing required field `title`",
  ]);

  assert.match(parse("---\nschema: \"1\"\n---\n").diagnostics[0]!.message, /schema: must be an integer/);
  assert.match(parse("---\nid: a\n---\n").diagnostics[0]!.message, /missing required field `schema`/);
  assert.deepEqual(codes(parse("---\n- a\n---\n").diagnostics), ["invalid-front-matter"]);
});

test("DOC-01: paths, links and unknown fields are read; field spans point at the bytes", () => {
  const doc = parse(
    spec({
      extra: "paths:\n  - src/combat/**\n  - 'src/ai/*.ts'\nlinks:\n  - {rel: refines, target: combat.core}\n  - rel: related_to\n    target: rendering.effects\n    why: beams\nowner: derek # custom",
      body: RULES,
    }),
  );
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.meta?.paths, ["src/combat/**", "src/ai/*.ts"]);
  assert.deepEqual(doc.links.map((l) => [l.rel, l.target]), [
    ["refines", "combat.core"],
    ["related_to", "rendering.effects"],
  ]);
  assert.equal(slice(doc, doc.links[0]!.span), "{rel: refines, target: combat.core}");
  assert.equal((doc.meta as Record<string, unknown>)["owner"], "derek");
  const fields = doc.frontMatter!.fields;
  assert.deepEqual([...fields.keys()], ["schema", "id", "kind", "status", "title", "paths", "links", "owner"]);
  assert.equal(slice(doc, fields.get("status")!.valueSpan!), "draft");
  assert.equal(slice(doc, fields.get("id")!.valueSpan!), "combat.weapons");
  assert.equal(slice(doc, doc.frontMatter!.yamlSpan).split("\n")[0], "schema: 1");
  assertSpansExact(doc);
});

test("DOC-01: an ID belongs to the document, not its path; a second file with it blocks both", () => {
  const moved = parse(spec({ body: RULES }), "specs/combat/weapons.md");
  assert.equal(moved.id, "combat.weapons");
  assert.equal(parse(spec({ body: RULES }), "specs/weapons.md").id, moved.id);

  const other = parse(spec({ body: RULES }), "specs/old/weapons.md");
  const third = parse(spec({ id: "combat.shields", body: RULES }), "specs/combat/shields.md");
  const set = buildSpecSet([other, moved, third]);
  const dup = set.diagnostics.filter((d) => d.code === "duplicate-document-id");
  assert.deepEqual(dup.map((d) => [d.path, d.line, d.severity]), [
    ["specs/combat/weapons.md", 3, "error"],
    ["specs/old/weapons.md", 3, "error"],
  ]);
  for (const d of dup) assert.match(d.message, /specs\/combat\/weapons\.md, specs\/old\/weapons\.md/);
  assert.deepEqual([...set.readOnlyPaths].sort(), ["specs/combat/weapons.md", "specs/old/weapons.md"]);
  assert.deepEqual(resolveAddress(set, parseAddress("combat.weapons#LASER-01")!), { ok: false, reason: "ambiguous-document" });
});

test("DOC-16: domain is a document kind; moving domain.md keeps its ID, and a second file with that ID reports both paths and blocks writes to either", () => {
  const front = (kind: string): string => `---\nschema: 1\nid: app.domain\nkind: ${kind}\nstatus: draft\ntitle: Vocabulary\npaths:\n  - src/**\n---\n\n${RULES}`;
  for (const kind of ["product", "domain", "behavior", "architecture", "implementation", "decision"]) {
    const doc = parse(front(kind), "specs/domain.md");
    assert.deepEqual(errors(doc.diagnostics), [], kind);
    assert.equal(doc.meta?.kind, kind);
  }
  assert.match(errors(parse(front("ontology")).diagnostics)[0]!.message, /kind: must be one of product, domain, behavior, architecture, implementation, decision/);

  // The ID is the document's, wherever the file stands.
  const before = parse(front("domain"), "specs/domain.md");
  const moved = parse(front("domain"), "specs/core/domain.md");
  assert.deepEqual([before.id, moved.id, moved.meta?.kind, moved.meta?.paths], ["app.domain", "app.domain", "domain", ["src/**"]]);
  assert.deepEqual(resolveAddress(buildSpecSet([moved]), parseAddress("app.domain#LASER-01")!).ok, true);
  assert.deepEqual(moved.rules.map((r) => [r.id, r.label]), [["LASER-01", "observed"]]);

  // A second file with the ID: both paths are named, and neither file is written to.
  const set = buildSpecSet([before, moved]);
  const dup = set.diagnostics.filter((d) => d.code === "duplicate-document-id");
  assert.deepEqual(dup.map((d) => [d.path, d.line, d.severity, d.blocksWrites]), [
    ["specs/core/domain.md", 3, "error", true],
    ["specs/domain.md", 3, "error", true],
  ]);
  for (const d of dup) assert.match(d.message, /document ID app\.domain is used by 2 files: specs\/core\/domain\.md, specs\/domain\.md/);
  assert.deepEqual([...set.readOnlyPaths].sort(), ["specs/core/domain.md", "specs/domain.md"]);
});

test("front matter: duplicate keys, bad YAML and missing delimiters are malformed files", () => {
  const dup = parse("---\nschema: 1\nid: a.b\nkind: behavior\nstatus: draft\ntitle: A\nid: a.c\n---\n## Requirements\n- [A-01] x\n");
  assert.deepEqual(errors(dup.diagnostics).map((d) => [d.code, d.line, d.column]), [["duplicate-key", 7, 1]]);
  assert.equal(dup.writable, false);
  assert.equal(dup.id, null);
  assert.equal(dup.rules.length, 1, "the body is still read");

  const bad = parse("---\nschema: 1\nid: a: b\n---\n");
  assert.equal(bad.diagnostics[0]!.code, "invalid-yaml");
  assert.equal(bad.diagnostics[0]!.line, 3);
  assert.equal(bad.writable, false);

  assert.deepEqual(errors(parse("## Requirements\n- [A-01] x\n").diagnostics).map((d) => [d.code, d.line]), [["missing-front-matter", 1]]);
  assert.deepEqual(parse("---\nschema: 1\n").diagnostics.map((d) => [d.code, d.line]), [["unterminated-front-matter", 1]]);
  assert.deepEqual(codes(parse("").diagnostics), ["missing-front-matter"]);
});

// --- DOC-02 -----------------------------------------------------------------

test("DOC-02: the marker decides the label; deleting {observed} makes the rule confirmed", () => {
  const observed = parse(spec({ body: RULES }));
  const rule = findRule(observed, "LASER-01")!;
  assert.equal(rule.label, "observed");
  assert.deepEqual([rule.marker!.kind, rule.marker!.raw], ["observed", "observed"]);

  const confirmed = parse(spec({ body: RULES.replace("{observed} ", "") }));
  assert.equal(findRule(confirmed, "LASER-01")!.label, "confirmed");
  assert.equal(findRule(confirmed, "LASER-01")!.marker, null);
  assert.equal(findRule(confirmed, "LASER-01")!.text, rule.text);
});

test("DOC-02: headings and list items inside code are ignored", () => {
  const body = [
    "## Requirements",
    "- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired.",
    "",
    "```md",
    "## Examples",
    "- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired.",
    "- [GHOST-01] Not a rule.",
    "```",
    "",
    "~~~",
    "## History",
    "- [OLD-01] {retired} Not archived.",
    "~~~",
    "",
    "    - [INDENTED-01] Indented code, not a rule.",
    "",
    "<!--",
    "- [COMMENTED-01] Commented out.",
    "## Requirements",
    "-->",
    "",
    "> - [QUOTED-01] Inside a quote.",
    "",
    "- [HIT-01] A miss deals no damage.",
    "  - [NESTED-01] A nested item is part of HIT-01.",
    "",
    "### Detail",
    "- [SUB-01] Under a subheading, still in Requirements.",
    "",
    "## Examples",
    "- [LASER-01] Given a hit on tick 42, health drops on tick 42.",
    "- [HIT-01] `- [FAKE-01] {observed} inline code` stays text.",
    "- [SUB-01] Given detail.",
    "",
  ].join("\n");
  const doc = parse(spec({ body }));
  assert.deepEqual(doc.diagnostics, []);
  assert.deepEqual(doc.sections.map((s) => s.name), ["Requirements", "Examples"]);
  assert.deepEqual(doc.rules.map((r) => r.id), ["LASER-01", "HIT-01", "SUB-01"]);
  assert.equal(doc.history.length, 0);
  assert.equal(
    findRule(doc, "HIT-01")!.text,
    "A miss deals no damage.\n  - [NESTED-01] A nested item is part of HIT-01.",
  );
  assert.equal(doc.examples[1]!.marker, null);
  assertSpansExact(doc);
});

test("DOC-02: rules need a well-formed unique ID; examples carry no marker", () => {
  const body = [
    "## Requirements",
    "- [LASER-01] One.",
    "- No tag here.",
    "- [laser-02] Lower case.",
    "- [LASER-01] Again.",
    "- [ ] A task box is not an ID.",
    "",
    "## Examples",
    "- [LASER-01] {observed} Marked example.",
    "",
  ].join("\n");
  const doc = parse(spec({ body }));
  assert.deepEqual(
    doc.diagnostics.map((d) => [d.code, d.line, d.severity]),
    [
      ["missing-id", 11, "error"],
      ["invalid-id", 12, "error"],
      ["duplicate-id", 13, "error"],
      ["invalid-id", 14, "error"],
      ["example-marker", 17, "error"],
    ],
  );
  assert.equal(doc.writable, false, "a duplicate ID makes addresses ambiguous");
});

test("DOC-02: list markers, indentation and spacing are reported as written", () => {
  const body = "## Requirements\n\n  *   [A-01]{observed}Tight.\n1. [A-02]   {disputed}   Spaced.   \n+ [A-03]\n\n## Examples\n- [A-01] e\n- [A-02] e\n- [A-03] e\n";
  const doc = parse(spec({ body }));
  assert.deepEqual(errors(doc.diagnostics), []);
  const [a, b, c] = doc.rules;
  assert.deepEqual([a!.indent, a!.bullet, a!.bulletGap, a!.label, a!.text], ["  ", "*", "   ", "observed", "Tight."]);
  assert.deepEqual([b!.bullet, b!.ordered, b!.label, b!.text], ["1.", true, "disputed", "Spaced."]);
  assert.equal(slice(doc, b!.span), "1. [A-02]   {disputed}   Spaced.   \n");
  assert.deepEqual([c!.bullet, c!.text, c!.label], ["+", "", "confirmed"]);
  assertSpansExact(doc);
});

// --- DOC-03 -----------------------------------------------------------------

test("DOC-03: addresses are doc#ID", () => {
  assert.deepEqual(parseAddress("combat.weapons#LASER-01"), { documentId: "combat.weapons", localId: "LASER-01" });
  assert.deepEqual(parseAddress("combat.weapons"), { documentId: "combat.weapons", localId: null });
  assert.equal(parseAddress("combat.weapons#laser-01"), null);
  assert.equal(parseAddress("Combat#LASER-01"), null);
  assert.equal(parseAddress("#LASER-01"), null);
  assert.equal(formatAddress("combat.weapons", "LASER-01"), "combat.weapons#LASER-01");

  const set = buildSpecSet([parse(spec({ body: RULES }))]);
  const hit = resolveAddress(set, parseAddress("combat.weapons#LASER-01")!);
  assert.ok(hit.ok && hit.rule?.id === "LASER-01" && hit.document.id === "combat.weapons");
  const whole = resolveAddress(set, parseAddress("combat.weapons")!);
  assert.ok(whole.ok && whole.rule === null);
  assert.deepEqual(resolveAddress(set, parseAddress("combat.weapons#BEAM-01")!), { ok: false, reason: "unknown-rule" });
  assert.deepEqual(resolveAddress(set, parseAddress("combat.shields#A-01")!), { ok: false, reason: "unknown-document" });
});

test("DOC-03: the next ID is one above every active or archived ID with the prefix", () => {
  assert.equal(nextLocalId("LASER", []), "LASER-01");
  assert.equal(nextLocalId("LASER", ["LASER-01", "HIT-07", "LASER"]), "LASER-02");
  assert.equal(nextLocalId("LASER", ["LASER-09"]), "LASER-10");
  assert.equal(nextLocalId("LASER", ["LASER-99"]), "LASER-100");
  assert.equal(nextLocalId("LASER", ["LASER-007"]), "LASER-08");
  assert.equal(nextLocalId("AUTO", ["AUTO-CANNON-05"]), "AUTO-01");
  assert.equal(nextLocalId("AUTO-CANNON", ["AUTO-CANNON-05"]), "AUTO-CANNON-06");
  assert.deepEqual(parseLocalId("AUTO-CANNON-05"), { prefix: "AUTO-CANNON", number: 5 });
  assert.deepEqual(parseLocalId("SHIELD"), { prefix: "SHIELD", number: null });
  assert.equal(isBarePrefix("SHIELD"), true);
  assert.equal(isBarePrefix("SHIELD-01"), false);
});

test("DOC-03: with LASER-01 archived as {superseded LASER-02}, the next laser rule is LASER-03, and LASER-02 before it exists", () => {
  const archivedOnly = [
    "## Requirements",
    "- [HIT-01] A miss deals no damage.",
    "",
    "## Examples",
    "- [HIT-01] Given a miss, health is unchanged.",
    "",
    "## History",
    "- [LASER-01] {retired} A laser hit applies its damage on the tick it is fired.",
    "- [LASER-01] Given a laser hit on tick 42, health drops on tick 42.",
    "",
  ].join("\n");
  const before = parse(spec({ body: archivedOnly }));
  assert.deepEqual(before.diagnostics, []);
  assert.equal(allocateLocalId(before, "LASER"), "LASER-02");
  assert.equal(allocateLocalId(before, "HIT"), "HIT-02");
  assert.equal(allocateLocalId(before, "BEAM"), "BEAM-01");

  const superseded = [
    "## Requirements",
    "- [LASER-02] A laser hit applies its damage one tick after it is fired.",
    "",
    "## Examples",
    "- [LASER-02] Given a laser hit on tick 42, health drops on tick 43.",
    "",
    "## History",
    "- [LASER-01] {superseded LASER-02} A laser hit applies its damage on the tick it is fired.",
    "- [LASER-01] Given a laser hit on tick 42, health drops on tick 42.",
    "",
  ].join("\n");
  const doc = parse(spec({ status: "accepted", body: "## Intent\nTiming.\n\n" + superseded }));
  assert.deepEqual(doc.diagnostics, []);
  const old = findRule(doc, "LASER-01")!;
  assert.deepEqual([old.section, old.role, old.label, old.marker!.target], ["history", "rule", "superseded", "LASER-02"]);
  assert.deepEqual(examplesFor(doc, old).map((e) => e.role), ["example"]);
  assert.deepEqual(activeRules(doc).map((r) => r.id), ["LASER-02"]);
  assert.deepEqual(archivedRules(doc).map((r) => r.id), ["LASER-01"]);
  assert.equal(allocateLocalId(doc, "LASER"), "LASER-03");
});

test("DOC-03: History is checked: no reuse of an archived ID, markers required, targets exist", () => {
  const body = [
    "## Requirements",
    "- [LASER-01] Reused.",
    "",
    "## Examples",
    "- [LASER-01] e",
    "- [BEAM-01] Example left behind.",
    "",
    "## History",
    "- [LASER-01] {retired} Old.",
    "- [BEAM-01] {superseded BEAM-09} Old beam.",
    "- [HIT-01] {observed} Not an archive marker.",
    "- [GONE-01] Example with no archived rule.",
    "",
  ].join("\n");
  const doc = parse(spec({ body }));
  assert.deepEqual(
    doc.diagnostics.map((d) => [d.code, d.line]),
    [
      ["orphan-example", 14],
      ["duplicate-id", 17],
      ["unknown-superseded-target", 18],
      ["history-marker", 19],
      ["orphan-example", 20],
    ],
  );
  assert.match(doc.diagnostics[0]!.message, /belongs in History/);
  assert.match(doc.diagnostics[1]!.message, /never reused/);
});

test("NEW-07: a bare prefix is a note until check --fix allocates it", () => {
  const body = "## Requirements\n- [SHIELD] Shields absorb damage before health.\n\n## Examples\n- [SHIELD] Given 5 shield and 3 damage, health is unchanged.\n";
  const doc = parse(spec({ body }));
  assert.deepEqual(doc.diagnostics.map((d) => [d.code, d.severity, d.line]), [["unallocated-id", "note", 10]]);
  assert.equal(doc.rules[0]!.label, "confirmed");
  assert.equal(doc.writable, true);
  assert.equal(allocateLocalId(doc, parseLocalId(doc.rules[0]!.id!).prefix), "SHIELD-01");
});

// --- DOC-04 -----------------------------------------------------------------

test("DOC-04: an accepted document needs an example for every confirmed rule", () => {
  const body = (marker: string): string =>
    `## Intent\nTiming.\n\n## Requirements\n- [LASER-01] ${marker}A laser hit applies its damage on the tick it is fired.\n\n## Examples\n`;
  const confirmed = parse(spec({ status: "accepted", body: body("") }));
  assert.deepEqual(confirmed.diagnostics.map((d) => [d.code, d.severity, d.line]), [["missing-example", "error", 13]]);
  assert.equal(confirmed.writable, true, "adding the example must stay possible");

  const observed = parse(spec({ status: "accepted", body: body("{observed} ") }));
  assert.deepEqual(observed.diagnostics.map((d) => [d.code, d.severity]), [["missing-example", "note"]]);

  const disputed = parse(spec({ status: "accepted", body: body("{disputed} ") }));
  assert.deepEqual(disputed.diagnostics.map((d) => [d.code, d.severity]), [["missing-example", "error"]]);

  const draft = parse(spec({ status: "draft", body: body("") }));
  assert.deepEqual(draft.diagnostics.map((d) => [d.code, d.severity]), [["missing-example", "note"]]);
});

test("DOC-04: an accepted document needs a nonempty Intent", () => {
  const rest = "## Requirements\n- [A-01] x\n\n## Examples\n- [A-01] y\n";
  assert.deepEqual(codes(parse(spec({ status: "accepted", body: rest })).diagnostics), ["missing-intent"]);
  assert.deepEqual(codes(parse(spec({ status: "accepted", body: "## Intent\n\n" + rest })).diagnostics), ["missing-intent"]);
  assert.deepEqual(
    codes(parse(spec({ status: "accepted", body: "## Intent\n<!-- todo -->\n\n" + rest })).diagnostics),
    ["missing-intent"],
  );
  assert.deepEqual(parse(spec({ status: "accepted", body: "## Intent\nWhy.\n\n" + rest })).diagnostics, []);
  assert.deepEqual(parse(spec({ status: "draft", body: rest })).diagnostics, []);
});

test("DOC-04: an orphan example is an error in any document", () => {
  const doc = parse(spec({ body: RULES + "- [BEAM-01] Given a beam.\n" }));
  assert.deepEqual(doc.diagnostics.map((d) => [d.code, d.severity, d.line]), [["orphan-example", "error", 17]]);
});

test("section names: duplicates are errors, near misses are notes, custom sections are kept", () => {
  const body = "## Intent\nx\n\n## requirements\n- [A-01] ignored\n\n## Requirements\n- [B-01] x\n\n## Requirements\n- [C-01] y\n\n## Rationale\n- [Z-01] plain list\n";
  const doc = parse(spec({ body }));
  assert.deepEqual(doc.diagnostics.map((d) => [d.code, d.severity, d.line]), [
    ["section-name-case", "note", 12],
    ["missing-example", "note", 16],
    ["duplicate-section", "error", 18],
    ["missing-example", "note", 19],
  ]);
  assert.deepEqual(doc.sections.map((s) => s.role), ["intent", "other", "requirements", "requirements", "other"]);
  assert.equal(findSection(doc, "requirements")!.line, 15);
  assert.equal(doc.sections.at(-1)!.items.length, 0);
});

// --- DOC-05 -----------------------------------------------------------------

const linked = (id: string, links: [string, string][], status = "draft"): ReturnType<typeof parse> =>
  parse(
    spec({
      id,
      status,
      extra: links.length ? "links:\n" + links.map(([rel, target]) => `  - {rel: ${rel}, target: ${target}}`).join("\n") : "",
      body: "## Intent\nWhy.\n",
    }),
    `specs/${id}.md`,
  );

test("DOC-05: a link to a missing document blocks acceptance and is a note on a draft", () => {
  const accepted = buildSpecSet([linked("a", [["depends_on", "missing.doc"]], "accepted")]);
  assert.deepEqual(accepted.diagnostics.map((d) => [d.code, d.severity, d.path, d.line]), [
    ["unresolved-link", "error", "specs/a.md", 8],
  ]);
  const draft = buildSpecSet([linked("a", [["depends_on", "missing.doc"]])]);
  assert.deepEqual(draft.diagnostics.map((d) => [d.code, d.severity]), [["unresolved-link", "note"]]);
  const resolved = buildSpecSet([linked("a", [["depends_on", "b"]], "accepted"), linked("b", [])]);
  assert.deepEqual(resolved.diagnostics, []);
});

test("DOC-05: two documents that refine each other fail validation", () => {
  const set = buildSpecSet([linked("a", [["refines", "b"]]), linked("b", [["refines", "a"]])]);
  assert.deepEqual(set.diagnostics.map((d) => [d.code, d.severity, d.path, d.message]), [
    ["refines-cycle", "error", "specs/a.md", "refines cycle: a -> b -> a"],
    ["refines-cycle", "error", "specs/b.md", "refines cycle: b -> a -> b"],
  ]);
  const self = buildSpecSet([linked("a", [["refines", "a"]])]);
  assert.deepEqual(codes(self.diagnostics), ["refines-cycle"]);
  const long = buildSpecSet([
    linked("a", [["refines", "b"]]),
    linked("b", [["refines", "c"]]),
    linked("c", [["refines", "a"]]),
    linked("d", [["refines", "a"]]),
  ]);
  assert.deepEqual(errors(long.diagnostics).map((d) => d.path), ["specs/a.md", "specs/b.md", "specs/c.md"]);
});

test("DOC-05: dependency cycles are reported for review; mutual related_to is allowed", () => {
  const deps = buildSpecSet([linked("a", [["depends_on", "b"]]), linked("b", [["depends_on", "a"]])]);
  assert.deepEqual(deps.diagnostics.map((d) => [d.code, d.severity]), [
    ["dependency-cycle", "note"],
    ["dependency-cycle", "note"],
  ]);
  const related = buildSpecSet([linked("a", [["related_to", "b"]]), linked("b", [["related_to", "a"]])]);
  assert.deepEqual(related.diagnostics, []);
  // A cycle must stay within one relation.
  const mixed = buildSpecSet([linked("a", [["refines", "b"]]), linked("b", [["depends_on", "a"]])]);
  assert.deepEqual(mixed.diagnostics, []);
  const badRel = linked("a", [["blocks", "b"]]);
  assert.match(badRel.diagnostics[0]!.message, /links\.0\.rel: must be one of depends_on, refines, related_to/);
});

// --- DOC-06 -----------------------------------------------------------------

test("DOC-06: schema 2 beside a valid schema 1 file is reported and the valid file is still read", () => {
  const future = parse(
    "---\nschema: 2\nid: combat.shields\nkind: capability\nstatus: live\n---\n\n## Requirements\n- [SHIELD-01] {proposed} Future syntax.\n- [SHIELD-01] Duplicate by today's rules.\n",
    "specs/shields.md",
  );
  assert.deepEqual(future.diagnostics.map((d) => [d.code, d.severity, d.line, d.blocksWrites]), [
    ["unsupported-schema", "error", 2, true],
  ]);
  assert.equal(future.writable, false);
  assert.equal(future.frontMatter!.schemaVersion, 2);
  assert.equal(future.id, "combat.shields");
  assert.equal(future.meta, null);
  assert.equal(future.rules.length, 2, "read, but not judged by schema 1 rules");

  const valid = parse(spec({ extra: "links:\n  - {rel: related_to, target: combat.shields}", body: RULES }), "specs/weapons.md");
  const set = buildSpecSet([future, valid]);
  assert.deepEqual(codes(set.diagnostics), ["unsupported-schema"]);
  assert.deepEqual([...set.readOnlyPaths], ["specs/shields.md"]);
  assert.equal(findRule(set.byId.get("combat.weapons")![0]!, "LASER-01")!.label, "observed");
});

test("DOC-06: an unknown marker opens the file read-only", () => {
  for (const marker of ["{proposed}", "{superseded}", "{superseded laser-02}", "{Observed}", "{observed disputed}"]) {
    const doc = parse(spec({ body: RULES.replace("{observed}", marker) }));
    assert.deepEqual(doc.diagnostics.map((d) => [d.code, d.severity, d.line, d.column]), [["unknown-marker", "error", 13, 14]], marker);
    assert.equal(doc.writable, false);
    assert.equal(doc.rules[0]!.label, "unknown");
    assert.equal(slice(doc, doc.rules[0]!.marker!.span), marker);
  }
  assert.deepEqual(parseMarker("superseded LASER-02"), { kind: "superseded", target: "LASER-02" });
  // Braces later in the text are text.
  const later = parse(spec({ body: RULES.replace("{observed} A laser", "A {laser}") }));
  assert.deepEqual(later.diagnostics, []);
  assert.equal(later.rules[0]!.text.startsWith("A {laser} hit"), true);
});

test("DOC-06: unknown fields, custom sections and comments are kept as bytes outside the item spans", () => {
  const body = "Preamble before any section.\n\n## Intent\nWhy.\n\n## Requirements\n<!-- note -->\n- [A-01] x\n\n## Open questions\n- anything goes\n\n## Examples\n- [A-01] y\n";
  const content = spec({ extra: "x-team: combat", body });
  const doc = parse(content);
  assert.deepEqual(doc.diagnostics, []);
  const rule = doc.rules[0]!;
  const without = content.slice(0, rule.span.start) + content.slice(rule.span.end);
  assert.equal(without, content.replace("- [A-01] x\n", ""));
  assert.ok(without.includes("<!-- note -->\n") && without.includes("x-team: combat") && without.includes("Preamble"));
  assert.equal(slice(doc, { start: doc.frontMatter!.span.end, end: doc.sections[0]!.span.start }), "\nPreamble before any section.\n\n");
});

test("section contentEnd marks where an item can be appended", () => {
  const doc = parse(spec({ body: "## Requirements\n\n\n## Examples\n- [A-01] y\n\n\n" }));
  const req = findSection(doc, "requirements")!;
  assert.equal(req.contentEnd, req.headingSpan.end);
  assert.equal(req.hasContent, false);
  const ex = findSection(doc, "examples")!;
  assert.equal(ex.contentEnd, ex.items[0]!.span.end);
  assert.equal(ex.span.end, doc.bytes.length);
  assert.equal(notes(doc.diagnostics).length, 0);
});

test("awkward Markdown keeps item spans whole-line and exact", () => {
  const body = [
    "Requirements",
    "------------",
    "",
    "- [A-01] Loose item.",
    "",
    "  Second paragraph of A-01.",
    "",
    "- [A-02] Lazy",
    "continuation line.",
    "- [A-03] Ends with code:",
    "",
    "  ```",
    "  ## Not a heading",
    "  ```",
    "-   [A-04] Trailing spaces.   ",
    "",
    "Paragraph between lists.",
    "",
    "* [A-05] {observed} Second list.",
    "",
    "## Examples ##",
    "- [A-01] e",
    "- [A-02] e",
    "- [A-03] e",
    "- [A-04] e",
    "- [A-05] e",
    "-",
  ].join("\n");
  const doc = parse(spec({ body }));
  assertSpansExact(doc);
  assert.deepEqual(doc.sections.map((s) => [s.name, s.role]), [["Requirements", "requirements"], ["Examples", "examples"]]);
  assert.equal(slice(doc, doc.sections[0]!.headingSpan), "Requirements\n------------\n");
  assert.deepEqual(doc.rules.map((r) => r.id), ["A-01", "A-02", "A-03", "A-04", "A-05"]);
  assert.equal(slice(doc, doc.rules[0]!.span), "- [A-01] Loose item.\n\n  Second paragraph of A-01.\n");
  assert.equal(slice(doc, doc.rules[1]!.span), "- [A-02] Lazy\ncontinuation line.\n");
  assert.equal(slice(doc, doc.rules[2]!.span), "- [A-03] Ends with code:\n\n  ```\n  ## Not a heading\n  ```\n");
  assert.equal(slice(doc, doc.rules[3]!.span), "-   [A-04] Trailing spaces.   \n");
  assert.equal(doc.rules[3]!.text, "Trailing spaces.");
  assert.equal(doc.rules[3]!.bulletGap, "   ");
  const last = doc.examples.at(-1)!;
  assert.deepEqual([last.id, last.text, last.lineEnding, slice(doc, last.span)], [null, "", "", "-"]);
  assert.deepEqual(doc.diagnostics.map((d) => [d.code, d.line]), [["missing-id", 35]]);
});
