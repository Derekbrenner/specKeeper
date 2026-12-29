import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunUsage } from "../../src/runs/index.ts";
import { asked, changeText, commitRangeOf, costOf, countsOf, durationOf, money, parseDiff, tokensOf } from "../../src/web/src/runs/format.ts";
import { unifiedDiff } from "../../src/write/index.ts";
import { documentRun } from "../run-records.ts";

const usage = (changes: Partial<RunUsage>): RunUsage => ({ requests: 1, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.42, costAtLeastUsd: 0.42, costBasis: "billed", ...changes });
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test("UI-05: unknown, zero, estimated, billed and no-model costs each read differently, and unknown is never a number", () => {
  const replayed = costOf(documentRun().usage);
  assert.deepEqual([replayed.kind, replayed.text], ["unknown", "Unknown"]);
  assert.match(replayed.explain, /replayed.*Unknown is not zero/);
  assert.doesNotMatch(replayed.text, /\d/);

  const zero = costOf(usage({ costUsd: 0, costAtLeastUsd: 0 }));
  assert.deepEqual([zero.kind, zero.text], ["billed", "$0.00"]);
  const billed = costOf(usage({}));
  assert.deepEqual([billed.kind, billed.text], ["billed", "$0.42"]);
  const estimated = costOf(usage({ costBasis: "estimated" }));
  assert.deepEqual([estimated.kind, estimated.text], ["estimated", "≈ $0.42"]);
  assert.match(estimated.explain, /estimate at list price, not a charge/);
  const partly = costOf(usage({ costUsd: null, costAtLeastUsd: 0.1 }));
  assert.deepEqual([partly.kind, partly.text], ["at-least", "At least $0.10"]);
  assert.match(partly.explain, /total is unknown/);
  const unreported = costOf(usage({ costUsd: null, costAtLeastUsd: null, costBasis: null }));
  assert.equal(unreported.kind, "unknown");
  assert.match(unreported.explain, /provider did not report/);
  assert.deepEqual([costOf(null).kind, costOf(null).text], ["none", "No model"]);
  assert.equal(new Set([replayed, zero, billed, estimated, partly, costOf(null)].map((c) => `${c.kind}:${c.text}`)).size, 6);

  assert.deepEqual([money(0), money(0.0031), money(0.07), money(0.2184), money(0.5), money(12.345)], ["$0.00", "$0.0031", "$0.07", "$0.22", "$0.50", "$12.35"]);
});

test("token counts are a total with its parts, or unknown, or nothing to count", () => {
  assert.deepEqual([tokensOf(usage({})).kind, tokensOf(usage({})).text], ["known", "1.2k"]);
  assert.match(tokensOf(usage({ cacheReadTokens: 5000 })).explain, /1 request: 1,000 in, 200 out, 5,000 read from cache/);
  assert.equal(tokensOf(usage({ outputTokens: null })).kind, "unknown");
  assert.equal(tokensOf(documentRun().usage).kind, "unknown");
  assert.equal(tokensOf(null).kind, "none");
});

test("a run nobody saw end has no duration, and a running one has the time since it started", () => {
  const start = "2026-01-02T03:04:05.000Z";
  const at = Date.parse(start);
  assert.equal(durationOf({ outcome: "succeeded", durationMs: 12_500, startedAt: start }, at).text, "12.5 s");
  assert.deepEqual([durationOf({ outcome: "interrupted", durationMs: null, startedAt: start }, at).kind, durationOf({ outcome: "interrupted", durationMs: null, startedAt: start }, at).text], ["unknown", "Unknown"]);
  assert.equal(durationOf({ outcome: "running", durationMs: null, startedAt: start }, at + 75_000).text, "1 min 15 s");
  assert.equal(durationOf({ outcome: "succeeded", durationMs: 0, startedAt: start }, at).text, "0 ms");
});

test("the words for a run: its command as typed, its commits, its counts and its changes", () => {
  assert.equal(asked({ command: "document", args: ["src/my code", "--yes", ""] }), 'document "src/my code" --yes ""');
  assert.equal(commitRangeOf(null), null);
  assert.equal(commitRangeOf({ from: null, to: "b".repeat(40) }), "up to bbbbbbbbbb");
  assert.equal(commitRangeOf({ from: "a".repeat(40), to: "b".repeat(40) }), "aaaaaaaaaa..bbbbbbbbbb");
  const counts = countsOf({ filesWritten: 1, filesSkipped: 0, rulesAdded: 3, rulesRewritten: 0, rulesRetired: 0, rulesRemoved: 0, rulesSuperseded: 0, rulesConfirmed: 0, idsAllocated: 0, disputesRaised: 1, evidenceRejected: 1, evidenceRepaired: 0, errors: 0 });
  assert.deepEqual(counts.filter((c) => c.n > 0).map((c) => c.text), ["1 file written", "3 rules added", "1 dispute raised", "1 evidence rejection"]);
  assert.deepEqual(counts.filter((c) => c.problem).map((c) => c.key), ["disputesRaised", "evidenceRejected"]);
  assert.equal(counts.find((c) => c.key === "rulesRetired")!.text, "0 rules retired");
  assert.equal(changeText("superseded", "a#B-02"), "Superseded by a#B-02");
  assert.equal(changeText("added", null), "Added");
});

test("a diff is read into files and numbered lines, whatever its lines look like", () => {
  const before = "one\n-- not a header\n--- a/trap\nfour\nfive\nsix\nseven\neight\nnine\nten\n";
  const after = "one\n+++ b/trap\nfour\nfive\nsix\nseven\neight\nnine\nten, changed";
  const diff = unifiedDiff("specs/a b.md", bytes(before), bytes(after)) + unifiedDiff("specs/new.md", null, bytes("first\nsecond\n")) + unifiedDiff("specs/gone.md", bytes("only\n"), null);
  const files = parseDiff(diff);
  assert.deepEqual(files.map((f) => [f.path, f.change, f.added, f.removed]), [["specs/a b.md", "changed", 2, 3], ["specs/new.md", "created", 2, 0], ["specs/gone.md", "deleted", 0, 1]]);
  const [changed, created] = files;
  // Lines that look like file headers are lines of the first file.
  assert.deepEqual(changed!.lines.filter((l) => l.kind === "-").map((l) => [l.oldLine, l.text]), [[2, "-- not a header"], [3, "--- a/trap"], [10, "ten"]]);
  assert.deepEqual(changed!.lines.filter((l) => l.kind === "+").map((l) => [l.newLine, l.text]), [[2, "+++ b/trap"], [9, "ten, changed"]]);
  assert.deepEqual(changed!.lines.at(-1), { kind: "\\", text: "No newline at end of file", oldLine: null, newLine: null });
  assert.deepEqual(created!.lines.map((l) => [l.kind, l.newLine, l.text]), [["@", null, "@@ -0,0 +1,2 @@"], ["+", 1, "first"], ["+", 2, "second"]]);
  // Every line of the diff is accounted for, in order.
  assert.equal(files.reduce((n, f) => n + f.lines.length, 0) + 2 * files.length, diff.split("\n").length - 1);

  const record = parseDiff(documentRun().diff);
  assert.deepEqual([record.length, record[0]!.path, record[0]!.change, record[0]!.removed], [1, "specs/combat/weapons.md", "created", 0]);
  assert.ok(record[0]!.added > 10);
  // Text that is no diff is shown, not dropped; markup stays text.
  assert.deepEqual(parseDiff("<script>alert(1)</script>\nplain"), [{ path: "", change: "changed", added: 0, removed: 0, lines: [{ kind: " ", text: "<script>alert(1)</script>", oldLine: null, newLine: null }, { kind: " ", text: "plain", oldLine: null, newLine: null }] }]);
  assert.deepEqual(parseDiff(""), []);
});
