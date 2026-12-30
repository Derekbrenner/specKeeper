/** What the start page and the run page work out about an import and an audit (UI-14, UI-16, NEW-19). Pure functions: no DOM. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuditCorrectionRecord } from "../../src/runs/schema.ts";
import { correctionGroups, featureTicks, mappedImport, specSize, stepLines } from "../../src/web/src/runs/import.ts";

const DOCUMENTS = [
  { key: "*", paths: ["*"], files: ["README.md"] },
  { key: "src/cart/**", paths: ["src/cart/**"], files: ["src/cart/cart.ts", "src/cart/total.ts"] },
  { key: "src/checkout/**", paths: ["src/checkout/**"], files: ["src/checkout/pay.ts"] },
  { key: "specs/app/payment.md", paths: ["src/payment/**", "src/bank/**"], files: ["src/bank/iban.ts", "src/payment/server.ts"] },
  { key: "vendor/lib/**", paths: ["vendor/lib/**"], files: ["vendor/lib/lib.js"] },
];
const FEATURES = [
  { name: "Cart", scope: "What is in the cart.", reason: "cart totals", keys: ["src/cart/**"] },
  { name: "Checkout", scope: "Paying.", reason: "payment", keys: ["src/checkout/**", "specs/app/payment.md", "src/gone/**"] },
];

test("UI-14: the request of an import holds the ticked features with the globs of their ticked folders, and the paths that plan back to them", () => {
  const all = new Set(FEATURES.flatMap((f) => f.keys));
  assert.deepEqual(mappedImport(DOCUMENTS, FEATURES, all), {
    paths: ["src"],
    features: [
      { name: "Cart", scope: "What is in the cart.", paths: ["src/cart/**"] },
      // A document that exists covers what it covers; a folder the plan does not have is not sent.
      { name: "Checkout", scope: "Paying.", paths: ["src/checkout/**", "src/payment/**", "src/bank/**"] },
    ],
  });
  // Unticking a feature leaves the other; unticking a folder leaves the rest of its feature.
  assert.deepEqual(mappedImport(DOCUMENTS, FEATURES, new Set(["src/checkout/**", "specs/app/payment.md"]))!.features.map((f) => f.name), ["Checkout"]);
  assert.deepEqual(mappedImport(DOCUMENTS, FEATURES, new Set(["src/cart/**", "src/checkout/**"])), {
    paths: ["src/cart", "src/checkout"],
    features: [{ name: "Cart", scope: "What is in the cart.", paths: ["src/cart/**"] }, { name: "Checkout", scope: "Paying.", paths: ["src/checkout/**"] }],
  });
  // A folder ticked by hand that is in no feature is not part of an import, and nothing ticked is nothing to start.
  assert.deepEqual(mappedImport(DOCUMENTS, FEATURES, new Set(["vendor/lib/**", "src/cart/**"]))!.paths, ["src/cart"]);
  assert.equal(mappedImport(DOCUMENTS, FEATURES, new Set(["vendor/lib/**"])), null);
  // A folder two features name stays in the first.
  const twice = mappedImport(DOCUMENTS, [FEATURES[0]!, { ...FEATURES[1]!, keys: ["src/cart/**", "src/checkout/**"] }], all)!;
  assert.deepEqual(twice.features.map((f) => f.paths), [["src/cart/**"], ["src/checkout/**"]]);

  const usable = new Set(["src/checkout/**", "specs/app/payment.md"]);
  assert.equal(featureTicks(FEATURES[1]!, all, usable), "all");
  assert.equal(featureTicks(FEATURES[1]!, new Set(["src/checkout/**"]), usable), "some");
  assert.equal(featureTicks(FEATURES[1]!, new Set(["src/cart/**"]), usable), "none");
});

test("NEW-19: the steps of an import are shown with their share of the estimate, reading first, and an actual figure takes the estimate's place", () => {
  const step = (name: "writing" | "overview" | "audit", estimatedTokens: number, estimatedCostUsd: number | null) => ({ name, basis: `a guess for ${name}`, requests: 1, estimatedTokens, estimatedCostUsd, actual: null });
  const lines = stepLines({ estimatedTokens: 10_000, estimatedCostUsd: 1, steps: [step("writing", 3000, 0.3), step("overview", 1000, 0.1), step("audit", 2000, 0.2)] });
  assert.deepEqual(lines.map((l) => [l.key, l.tokens, l.requests, l.basis]), [
    ["reading", 4000, null, null],
    ["writing", 3000, 1, "a guess for writing"],
    ["overview", 1000, 1, "a guess for overview"],
    ["audit", 2000, 1, "a guess for audit"],
  ]);
  assert.ok(Math.abs(lines[0]!.costUsd! - 0.4) < 1e-9);
  assert.match(lines[3]!.what, /Audit of the whole specification/);

  const real = stepLines({ estimatedTokens: 9000, estimatedCostUsd: null, steps: [{ ...step("audit", 2000, null), actual: { requests: 2, estimatedTokens: 5000, estimatedCostUsd: null } }] });
  assert.deepEqual(real.map((l) => [l.key, l.tokens, l.requests, l.costUsd, l.basis]), [["reading", 4000, null, null, null], ["audit", 5000, 2, null, null]]);
  // A run that is no import has no steps to show.
  assert.deepEqual(stepLines({ estimatedTokens: 5, estimatedCostUsd: null }), []);
});

test("UI-16: an audit's corrections are grouped by kind in the order the command prints them", () => {
  const correction = (kind: AuditCorrectionRecord["kind"], reason: string): AuditCorrectionRecord => ({ kind, reason, category: null, before: [], after: [], moved: [], lost: [], citationsLeftOut: [], notes: [] });
  const groups = correctionGroups({ corrections: [correction("correct", "a"), correction("merge", "b"), correction("remove", "c"), correction("merge", "d")] });
  assert.deepEqual(groups.map((g) => [g.kind, g.title, g.corrections.map((c) => c.reason)]), [["merge", "Rules merged", ["b", "d"]], ["remove", "Rules removed", ["c"]], ["correct", "Rules corrected", ["a"]]]);
  assert.deepEqual(correctionGroups({ corrections: [] }), []);
  assert.equal(specSize({ documents: 36, rules: 381 }), "381 rules in 36 documents");
  assert.equal(specSize({ documents: 1, rules: 1 }), "1 rule in 1 document");
});
