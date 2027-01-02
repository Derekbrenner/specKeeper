import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { activeRules, archivedRules, examplesFor, findRule, loadSpecSet, parseDocument } from "../src/documents/index.ts";
import type { SpecDocument } from "../src/documents/index.ts";
import { PROJECT_ROOT, assertSpansExact, errors, markdownFiles, notes, slice } from "./helpers.ts";

const read = (path: string): Buffer => readFileSync(join(PROJECT_ROOT, path));
const fixture = (path: string): SpecDocument => parseDocument(read(`fixtures/${path}`), `fixtures/${path}`);

/** Replaces byte ranges, last first, the way the edit engine will. */
function splice(bytes: Uint8Array, edits: { at: number; remove?: number; insert?: string }[]): Buffer {
  let out = Buffer.from(bytes);
  for (const e of [...edits].sort((a, b) => b.at - a.at)) {
    out = Buffer.concat([out.subarray(0, e.at), Buffer.from(e.insert ?? ""), out.subarray(e.at + (e.remove ?? 0))]);
  }
  return out;
}

const specFixtures = markdownFiles("fixtures").filter((p) => p !== "fixtures/README.md");

test("the fixture set is the one this suite was written for", () => {
  assert.deepEqual(specFixtures, [
    "fixtures/document/expected-confirmed.md",
    "fixtures/document/expected.md",
    "fixtures/drift/expected-disputed.md",
    "fixtures/drift/expected-intended.md",
    "fixtures/drift/expected-observed.md",
    "fixtures/patch/after.md",
    "fixtures/patch/before.md",
    "fixtures/session/expected.md",
  ]);
});

for (const path of specFixtures) {
  test(`${path} parses and validates with no errors or notes`, () => {
    const doc = parseDocument(read(path), path);
    assert.deepEqual(doc.diagnostics, []);
    assert.equal(doc.writable, true);
    assert.equal(doc.id, "combat.weapons");
    assert.equal(doc.lineEnding, "\n");
    assert.equal(doc.endsWithNewline, true);
    assert.deepEqual(doc.sections.map((s) => s.role).slice(0, 3), ["intent", "requirements", "examples"]);
    assertSpansExact(doc);
  });
}

test("fixtures/README.md is not a spec file and says so", () => {
  const doc = parseDocument(read("fixtures/README.md"), "fixtures/README.md");
  assert.deepEqual(errors(doc.diagnostics).map((d) => [d.code, d.line]), [["missing-front-matter", 1]]);
  assert.equal(doc.writable, false);
});

test("document/expected.md holds three observed rules with one example each", () => {
  const doc = fixture("document/expected.md");
  assert.deepEqual(doc.meta?.paths, ["src/combat/**"]);
  assert.equal(doc.status, "draft");
  assert.deepEqual(doc.rules.map((r) => [r.id, r.label]), [
    ["HIT-01", "observed"],
    ["LASER-01", "observed"],
    ["AUTOCANNON-01", "observed"],
  ]);
  const laser = findRule(doc, "LASER-01")!;
  assert.equal(laser.text, "A laser hit applies its damage on the tick it is fired.");
  assert.equal(slice(doc, laser.span), "- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired.\n");
  assert.equal(laser.line, 16);
  assert.deepEqual(examplesFor(doc, laser).map((e) => e.text), [
    "Given a laser hit on tick 42, target health drops by 10 on tick 42.",
  ]);
});

test("labels in the other fixtures", () => {
  const labels = (path: string): string => fixture(path).rules.map((r) => `${r.id}:${r.label}`).join(" ");
  assert.equal(labels("document/expected-confirmed.md"), "HIT-01:observed LASER-01:confirmed AUTOCANNON-01:observed");
  assert.equal(labels("drift/expected-disputed.md"), "HIT-01:observed LASER-01:disputed AUTOCANNON-01:observed");
  assert.equal(labels("drift/expected-observed.md"), "HIT-01:observed LASER-01:observed AUTOCANNON-01:observed");
  assert.equal(labels("session/expected.md"), "HIT-01:observed LASER-01:confirmed AUTOCANNON-01:confirmed");
  assert.equal(labels("patch/after.md"), "HIT-01:confirmed LASER-01:confirmed");
});

test("drift/expected-intended.md archives LASER-01 with its example in History", () => {
  const doc = fixture("drift/expected-intended.md");
  assert.deepEqual(activeRules(doc).map((r) => r.id), ["HIT-01", "AUTOCANNON-01", "LASER-02"]);
  const [archived] = archivedRules(doc);
  assert.equal(archived?.id, "LASER-01");
  assert.equal(archived?.section, "history");
  assert.deepEqual(archived?.marker && [archived.marker.kind, archived.marker.target], ["superseded", "LASER-02"]);
  assert.deepEqual(doc.history.map((i) => [i.id, i.role]), [
    ["LASER-01", "rule"],
    ["LASER-01", "example"],
  ]);
  assert.equal(examplesFor(doc, archived!).length, 1);
  assert.equal(findRule(doc, "LASER-01"), archived);
});

test("spans are enough to turn patch/before.md into patch/after.md byte for byte", () => {
  const before = fixture("patch/before.md");
  const rule = before.rules.at(-1)!;
  const example = before.examples.at(-1)!;
  const made = splice(before.bytes, [
    {
      at: rule.span.end,
      insert: `${rule.indent}${rule.bullet}${rule.bulletGap}[LASER-01] A valid laser hit applies damage on the firing tick.${rule.lineEnding}`,
    },
    {
      at: example.span.end,
      insert: `${example.indent}${example.bullet}${example.bulletGap}[LASER-01] Given a valid laser hit on tick 42, target health decreases on tick 42.${example.lineEnding}`,
    },
  ]);
  assert.ok(made.equals(read("fixtures/patch/after.md")));
});

test("spans are enough to confirm, dispute and rewrite LASER-01 byte for byte", () => {
  const observed = fixture("document/expected.md");
  const rule = findRule(observed, "LASER-01")!;
  const markerToText = { at: rule.marker!.span.start, remove: rule.textSpan.start - rule.marker!.span.start };
  assert.ok(splice(observed.bytes, [markerToText]).equals(read("fixtures/document/expected-confirmed.md")));

  const confirmed = fixture("document/expected-confirmed.md");
  const plain = findRule(confirmed, "LASER-01")!;
  assert.ok(
    splice(confirmed.bytes, [{ at: plain.textSpan.start, insert: "{disputed} " }]).equals(
      read("fixtures/drift/expected-disputed.md"),
    ),
  );

  const example = examplesFor(observed, rule)[0]!;
  const width = (s: { start: number; end: number }): number => s.end - s.start;
  const rewritten = splice(observed.bytes, [
    { at: rule.textSpan.start, remove: width(rule.textSpan), insert: "A laser hit applies its damage one tick after it is fired." },
    { at: example.textSpan.start, remove: width(example.textSpan), insert: "Given a laser hit on tick 42, target health drops by 10 on tick 43." },
  ]);
  assert.ok(rewritten.equals(read("fixtures/drift/expected-observed.md")));
});

test("the project's own specs validate together", async () => {
  const set = await loadSpecSet({ projectRoot: PROJECT_ROOT, specRoot: "specs" });
  assert.deepEqual(errors(set.diagnostics), []);
  assert.deepEqual(new Set(notes(set.diagnostics).map((d) => d.code).filter((code) => code !== "alias-drift" && code !== "unreachable-state")), new Set(["missing-example"]), "beside what the domain model notes");
  assert.equal(set.readOnlyPaths.size, 0);
  // The specs keep growing, so this names the documents that must be there, not all there are.
  const ids = new Set(set.documents.filter((d) => !d.path.startsWith("specs/later/")).map((d) => d.id));
  for (const id of [
    "keeper.apply",
    "keeper.capture",
    "keeper.document",
    "keeper.format",
    "keeper.git",
    "keeper.privacy",
    "keeper.product",
    "keeper.review",
  ]) assert.ok(ids.has(id), id);
  for (const doc of set.documents) assertSpansExact(doc);
  const format = set.byId.get("keeper.format")![0]!;
  assert.deepEqual(format.links.map((l) => [l.rel, l.target]), [["depends_on", "keeper.product"]]);
  assert.equal(slice(format, format.links[0]!.span), "{rel: depends_on, target: keeper.product}");
  assert.ok(format.rules.length >= 10);
  assert.equal(format.examples.length, format.rules.length);
  assert.ok(format.rules.every((r) => r.label === "confirmed"));
});
