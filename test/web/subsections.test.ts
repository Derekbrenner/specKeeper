/** How the reader arranges a document's rules under its sub-section headings (UI-18). Pure functions: no DOM. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Rule, SubSection } from "../../src/server/shared/model.ts";
import { ruleGroups, subSectionAnchor } from "../../src/web/src/reader/subsections.ts";

const rule = (key: string, label: Rule["label"], subsection: string | null): Rule => ({ key, label, subsection }) as Rule;
const sub = (name: string, line: number, ruleKeys: string[]): SubSection => ({ name, line, rules: ruleKeys.length, rich: null, ruleKeys });

// combat.bombs: BOMB-01, then Blast shapes with SHAPE-01 to SHAPE-05, then Fuses, then a heading with prose and no rule yet.
const SHAPES = ["SHAPE-01", "SHAPE-02", "SHAPE-03", "SHAPE-04", "SHAPE-05"];
const BOMBS = {
  rules: [rule("BOMB-01", "confirmed", null), ...SHAPES.map((id, i) => rule(id, i < 3 ? "confirmed" : "observed", "Blast shapes")), rule("FUSE-01", "confirmed", "Fuses")],
  subsections: [sub("Blast shapes", 14, SHAPES), sub("Fuses", 25, ["FUSE-01"]), sub("Chain reactions", 29, [])],
};
const shape = (groups: ReturnType<typeof ruleGroups>): unknown => groups.map((g) => [g.sub?.name ?? null, g.rules.map((r) => r.key)]);

test("UI-18: the reader shows the rules above the first heading first, then each sub-section with its rules in file order, and a filter leaves out a sub-section with nothing to show", () => {
  // Nothing filtered: BOMB-01, then every heading in file order with its rules beneath it, the one without a rule too.
  assert.deepEqual(shape(ruleGroups(BOMBS, () => true, false)), [
    [null, ["BOMB-01"]],
    ["Blast shapes", SHAPES],
    ["Fuses", ["FUSE-01"]],
    ["Chain reactions", []],
  ]);
  // Each group carries its sub-section, so the heading and the prose go above its rules.
  assert.equal(ruleGroups(BOMBS, () => true, false)[1]!.sub, BOMBS.subsections[0]);

  // Only observed rules: the two of Blast shapes under their heading; headings with none of them, and the empty one, are gone.
  assert.deepEqual(shape(ruleGroups(BOMBS, (r) => r.label === "observed", true)), [["Blast shapes", ["SHAPE-04", "SHAPE-05"]]]);
  // Only confirmed: the rule above the first heading stays first.
  assert.deepEqual(shape(ruleGroups(BOMBS, (r) => r.label === "confirmed", true)), [
    [null, ["BOMB-01"]],
    ["Blast shapes", ["SHAPE-01", "SHAPE-02", "SHAPE-03"]],
    ["Fuses", ["FUSE-01"]],
  ]);
  // A filter that matches nothing leaves nothing, and the page then says so.
  assert.deepEqual(ruleGroups(BOMBS, () => false, true), []);

  // A document without sub-sections is one run of rules, and one without rules or headings is empty.
  assert.deepEqual(shape(ruleGroups({ rules: BOMBS.rules.slice(0, 2), subsections: [] }, () => true, false)), [[null, ["BOMB-01", "SHAPE-01"]]]);
  assert.deepEqual(ruleGroups({ rules: [], subsections: [] }, () => true, false), []);
  // No rule above the first heading: no empty run before it.
  assert.deepEqual(shape(ruleGroups({ rules: BOMBS.rules.slice(1, 6), subsections: BOMBS.subsections.slice(0, 1) }, () => true, false)), [["Blast shapes", SHAPES]]);

  // Two sub-sections with one name stay two: each has the rules that stand under it.
  const twice = { rules: [rule("A-01", "confirmed", "Notes"), rule("B-01", "confirmed", "Notes")], subsections: [sub("Notes", 10, ["A-01"]), sub("Notes", 14, ["B-01"])] };
  assert.deepEqual(shape(ruleGroups(twice, () => true, false)), [["Notes", ["A-01"]], ["Notes", ["B-01"]]]);
  assert.notEqual(subSectionAnchor("combat.bombs", 10), subSectionAnchor("combat.bombs", 14));
});
