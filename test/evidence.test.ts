import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSpecSet, findRule } from "../src/documents/index.ts";
import {
  EvidenceFileSchema,
  digestText,
  inspectEvidence,
  isEmptyEvidence,
  mayRewrite,
  parseEvidence,
  repairEvidence,
  supplant,
  ruleProvenance,
  serializeEvidence,
} from "../src/evidence/index.ts";
import type { EvidenceFile, RuleEvidence } from "../src/evidence/index.ts";
import { parse, spec } from "./helpers.ts";

const COMMIT = "a".repeat(40);
const entry = (text: string, extra: Partial<RuleEvidence> = {}): RuleEvidence => ({
  origin: "document",
  commit: COMMIT,
  time: "2026-01-02T03:04:05.000Z",
  model: "test-model",
  digest: digestText(text),
  sources: [{ path: "src/combat/weapons.ts", lines: [14, 17], quote: "target.health -= LASER_DAMAGE;" }],
  tests: [{ path: "src/combat/weapons.test.ts", name: "laser damages on the firing tick" }],
  ...extra,
});
const file = (rules: Record<string, RuleEvidence>): EvidenceFile => ({ schema: 1, document: "combat.weapons", rules, rejected: [] });
const context = { commit: COMMIT, time: "2026-02-02T00:00:00.000Z" };

test("DOC-07: evidence has one serialization whatever order it was built in", () => {
  const a = entry("A.");
  const reversed = Object.fromEntries(Object.entries(a).reverse()) as RuleEvidence;
  reversed.sources = [{ quote: a.sources[0]!.quote!, lines: [14, 17], path: a.sources[0]!.path }];
  const one = serializeEvidence(file({ "A-01": a, "B-01": entry("B.") }));
  const two = serializeEvidence(file({ "B-01": entry("B."), "A-01": reversed }));
  assert.equal(one, two);
  const back = parseEvidence(one, "combat.weapons");
  assert.ok(back.ok);
  assert.equal(serializeEvidence(back.file), one);
});

test("a full entry with dispute, dismissal, sessions and rejections survives a round trip", () => {
  const full: EvidenceFile = {
    ...file({
      "A-01": entry("A.", {
        confirm_hint: "Timing is a decision.",
        dispute: {
          status: "open", kind: "changed", commit: COMMIT, path: "src/a.ts", hunk: "@@ -1 +1 @@\n-a\n+b\n", before: "a", after: "b",
          sources: [{ path: "src/a.ts", lines: [1, 1] }], tests: [], proposed: { text: "B.", example: "Given b." }, time: null,
        },
        dismissed: [{ reason: "noise", commit: COMMIT, path: "src/a.ts", change_digest: digestText("x"), time: null }],
        sessions: [{ session: "s1", event: "e3", bytes: [22, 74], use: "confirmation" }],
      }),
    }),
    rejected: [{ id: "B-01", digest: digestText("B."), sources: [{ path: "src/a.ts", lines: [1, 2], digest: digestText("l") }], time: null }],
  };
  const back = parseEvidence(serializeEvidence(full), "combat.weapons");
  assert.deepEqual(back, { ok: true, file: full });
});

test("PRV-04: absolute and escaping paths and unknown fields are refused", () => {
  for (const path of ["/Users/someone/src/a.ts", "C:/src/a.ts", "~/a.ts", "../a.ts", "src/../../a.ts", "src\\a.ts"]) {
    const bad = file({ "A-01": entry("A.", { sources: [{ path, lines: [1, 1] }] }) });
    assert.equal(EvidenceFileSchema.safeParse(bad).success, false, path);
  }
  assert.equal(EvidenceFileSchema.safeParse(file({ "A-01": { ...entry("A."), text: "chat" } as RuleEvidence })).success, false);
  assert.equal(parseEvidence("<<<<<<< ours\n", "combat.weapons").ok, false);
  assert.equal(parseEvidence(serializeEvidence(file({})), "other").ok, false);
});

test("a digest ignores how a checkout ends lines and nothing else", () => {
  assert.equal(digestText("one\r\n  two"), digestText("one\n  two"));
  assert.notEqual(digestText("one two"), digestText("one  two"));
});

const DOC = parse(
  spec({
    body: "## Requirements\n- [KEPT-01] {observed} Kept.\n- [EDITED-01] {observed} Edited by hand.\n- [OWN-01] {observed} No entry.\n- [SURE-01] Reworded.\n- [HAND-01] By hand.\n- [CLEAR-01] Settled.\n",
  }),
);
const EVIDENCE = file({
  "KEPT-01": entry("Kept."),
  "EDITED-01": entry("Edited."),
  "SURE-01": entry("Original."),
  "GONE-01": entry("Gone."),
  "CLEAR-01": entry("Settled.", {
    dispute: { status: "open", kind: "removed", commit: COMMIT, path: "src/a.ts", hunk: "", before: "", after: "", sources: [], tests: [], proposed: null, time: null },
  }),
});

test("DOC-08: digests tell recorded, hand-edited, stale and hand-written rules apart", () => {
  const of = (id: string): [string, boolean] => {
    const rule = findRule(DOC, id)!;
    return [ruleProvenance(rule, EVIDENCE.rules[id]), mayRewrite(rule, EVIDENCE.rules[id])];
  };
  assert.deepEqual(of("KEPT-01"), ["recorded", true]);
  assert.deepEqual(of("EDITED-01"), ["hand-edited", false]);
  assert.deepEqual(of("OWN-01"), ["hand", false]);
  assert.deepEqual(of("SURE-01"), ["stale", false]);
  assert.deepEqual(of("CLEAR-01"), ["recorded", false]);
});

test("disagreements are notes, rules without an entry are silent and an unreadable file is an error", () => {
  const set = buildSpecSet([DOC]);
  const findings = inspectEvidence(set, new Map([["combat.weapons", { ok: true as const, file: EVIDENCE }]]));
  assert.deepEqual(
    findings.map((f) => [f.code, f.ruleId, f.severity, f.repairable]),
    [
      ["evidence-without-rule", "GONE-01", "note", true],
      ["hand-edited-rule", "EDITED-01", "note", false],
      ["evidence-mismatch", "SURE-01", "note", true],
      ["evidence-stale-dispute", "CLEAR-01", "note", true],
    ],
  );
  const bad = inspectEvidence(set, new Map([["combat.weapons", { ok: false as const, message: "broken" }]]));
  assert.deepEqual(bad.map((f) => [f.code, f.severity]), [["invalid-evidence", "error"]]);
});

test("repair follows the Markdown, keeps a hand edit protected and is settled after one pass", () => {
  const { file: fixed, repairs } = repairEvidence(DOC, EVIDENCE, context);
  assert.deepEqual(repairs.map((r) => [r.ruleId, r.kind]), [
    ["SURE-01", "refreshed"],
    ["GONE-01", "removed"],
    ["CLEAR-01", "dispute-cleared"],
    ["OWN-01", "recorded-as-hand"],
  ]);
  assert.deepEqual(fixed.rules["KEPT-01"], EVIDENCE.rules["KEPT-01"]);
  assert.deepEqual(fixed.rules["EDITED-01"], EVIDENCE.rules["EDITED-01"]);
  assert.equal(fixed.rules["SURE-01"]!.origin, "hand");
  assert.equal(fixed.rules["HAND-01"], undefined);
  assert.equal(mayRewrite(findRule(DOC, "OWN-01")!, fixed.rules["OWN-01"]), false);
  assert.deepEqual(repairEvidence(DOC, fixed, context).repairs, []);
});

test("CHECK-01: comparisons are optional, have one serialization, and stay when a rule is reworded", () => {
  const plain = serializeEvidence(file({ "A-01": entry("A.") }));
  assert.equal(plain.includes("checks"), false);
  const check: NonNullable<RuleEvidence["checks"]>[number] = {
    path: "src/a.test.ts", name: "a", rule: digestText("A."), examples: digestText("[]"), test: digestText("t"), day: "2026-01-02", model: "test-model",
    result: "no-longer", reason: "It expects 12.", quotes: [{ lines: [3, 3], quote: "equal(12)" }], agreed: digestText("s"), dismissed: { reason: "noise", day: "2026-01-03" },
  };
  const reversed = Object.fromEntries(Object.entries({ ...check, quotes: [{ quote: "equal(12)", lines: [3, 3] }] }).reverse()) as typeof check;
  const one = serializeEvidence(file({ "A-01": entry("A.", { checks: [check] }) }));
  assert.equal(serializeEvidence(file({ "A-01": entry("A.", { checks: [reversed] }) })), one);
  assert.deepEqual(parseEvidence(one, "combat.weapons"), { ok: true, file: file({ "A-01": entry("A.", { checks: [check] }) }) });
  // No other field, no path outside the project, and nothing but a day.
  for (const bad of [{ ...check, passes: true }, { ...check, path: "/Users/x/a.test.ts" }, { ...check, day: "2026-01-02T03:04:05Z" }]) {
    assert.equal(EvidenceFileSchema.safeParse(file({ "A-01": entry("A.", { checks: [bad] }) })).success, false);
  }
  const reworded = supplant(entry("A.", { checks: [check] }), { id: "A-01", text: "A.", time: context.time });
  assert.deepEqual([reworded.tests, reworded.checks], [[], [check]]);
});

test("ONT-02: the code a domain model cites survives a round trip, by slug in order, and an evidence file may hold nothing else", () => {
  const cite = (path: string, quote: string) => ({ commit: COMMIT, time: "2026-01-02T03:04:05.000Z", sources: [{ path, lines: [3, 9] as [number, number], quote }] });
  const domain: EvidenceFile = {
    schema: 1,
    document: "app.domain",
    rules: {},
    rejected: [],
    domain: {
      concepts: { requirement: cite("src/documents/document.ts", "readonly label"), document: { commit: "unknown", time: null, sources: [{ path: "src/documents/document.ts", lines: [1, 2] }] } },
      transitions: { confirm: cite("src/review/confirm.ts", "setMarker") },
    },
  };
  const text = serializeEvidence(domain);
  assert.deepEqual(parseEvidence(text, "app.domain"), { ok: true, file: domain });
  assert.equal(serializeEvidence((parseEvidence(text, "app.domain") as { file: EvidenceFile }).file), text);
  // Slugs in order and keys in schema order, so equal content is equal bytes.
  const scrambled: EvidenceFile = { ...domain, domain: { transitions: domain.domain!.transitions, concepts: { requirement: { sources: [{ quote: "readonly label", lines: [3, 9], path: "src/documents/document.ts" }], time: "2026-01-02T03:04:05.000Z", commit: COMMIT }, document: domain.domain!.concepts["document"]! } } };
  assert.equal(serializeEvidence(scrambled), text);
  assert.deepEqual(Object.keys(JSON.parse(text).domain.concepts), ["document", "requirement"]);
  assert.ok(text.indexOf('"concepts"') < text.indexOf('"transitions"'));
  // It is not empty while a concept cites code, and it is once none does: then the key is left out.
  assert.equal(isEmptyEvidence(domain), false);
  const none: EvidenceFile = { ...domain, domain: { concepts: {}, transitions: {} } };
  assert.equal(isEmptyEvidence(none), true);
  assert.equal("domain" in JSON.parse(serializeEvidence(none)), false);
  // Beside rules it is written after them and leaves them as they are.
  const both = serializeEvidence({ ...file({ "A-01": entry("A.") }), document: "app.domain", domain: domain.domain! });
  assert.deepEqual(Object.keys(JSON.parse(both)), ["schema", "document", "rules", "domain"]);
  assert.equal(JSON.stringify(JSON.parse(both).rules), JSON.stringify(JSON.parse(serializeEvidence(file({ "A-01": entry("A.") }))).rules));
  // An entry that cites nothing, or a field it does not have, is refused.
  assert.equal(parseEvidence(JSON.stringify({ ...domain, domain: { concepts: { requirement: { commit: COMMIT, time: null, sources: [] } } } }), "app.domain").ok, false);
  assert.equal(parseEvidence(JSON.stringify({ ...domain, domain: { concepts: { requirement: { ...cite("a.ts", "x"), approved: true } } } }), "app.domain").ok, false);
});
