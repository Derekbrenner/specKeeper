import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { digestText, evidencePath, findRejection, parseEvidence, readCitedLines, serializeEvidence } from "../src/evidence/index.ts";
import type { EvidenceFile, RuleEvidence } from "../src/evidence/index.ts";
import { MAX_WORTH_CONFIRMING, ReviewModelSchema, confirmRules, loadReview, rejectRule } from "../src/review/index.ts";
import type { ConfirmReport, RejectReport, ReviewModel } from "../src/review/index.ts";
import type { ContextReport } from "../src/context/index.ts";
import { listRuns, purgeLocal } from "../src/runs/index.ts";
import { applyChanges } from "../src/write/index.ts";
import { PROJECT_ROOT, spec } from "./helpers.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const fixture = (path: string): string => readFileSync(join(PROJECT_ROOT, "fixtures", path), "utf8");
const SPEC = "specs/combat/weapons.md";
const EVIDENCE = evidencePath("combat.weapons");
const LASER = "combat.weapons#LASER-01";
const CODE = { "src/combat/weapons.ts": fixture("repo/src/combat/weapons.ts"), "src/combat/weapons.test.ts": fixture("repo/src/combat/weapons.test.ts") };
const TIME = "2026-01-02T03:04:05.000Z";

/** The evidence `document` is to write for the recorded response. */
function fixtureEvidence(commit: string): EvidenceFile {
  const [doc] = JSON.parse(fixture("document/response.json")).documents;
  const rules: Record<string, RuleEvidence> = {};
  for (const r of doc.rules) {
    rules[`${r.prefix}-01`] = {
      origin: "document", commit, time: TIME, model: "replay", digest: digestText(r.text), sources: r.evidence, tests: r.tests,
      ...(r.confirm_hint === null ? {} : { confirm_hint: r.confirm_hint }),
    };
  }
  return { schema: 1, document: "combat.weapons", rules, rejected: [] };
}

/** The fixture repository right after `document`: code committed, specs and evidence not. */
function documented(change: (file: EvidenceFile) => void = () => {}, content = fixture("document/expected.md")): string {
  const dir = repository(CODE);
  const file = fixtureEvidence(git(dir, "rev-parse", "HEAD").trim());
  change(file);
  put(dir, { [SPEC]: content, [EVIDENCE]: serializeEvidence(file) });
  return dir;
}
function evidenceOf(dir: string): EvidenceFile {
  const parsed = parseEvidence(readText(dir, EVIDENCE), "combat.weapons");
  assert.ok(parsed.ok);
  return parsed.file;
}
const json = async <T>(dir: string, ...argv: string[]): Promise<{ code: number; value: T }> => {
  const { code, out } = await run(dir, ...argv, "--json");
  return { code, value: JSON.parse(out) as T };
};
const status = async (dir: string): Promise<ReviewModel> => ReviewModelSchema.parse((await json(dir, "status")).value);

const proposed = JSON.parse(fixture("drift/response.json")).findings[0].proposed as { text: string; example: string };
const HUNK = "@@ -13,3 +13,3 @@\n-  target.health -= LASER_DAMAGE;\n+  world.pending.push(1);\n";
/** The fixture after the drift, with the evidence sync is to record. */
function disputed(state: "open" | "regression" = "open"): string {
  return documented((file) => {
    file.rules["LASER-01"]!.dispute = {
      status: state, kind: "changed", commit: "b".repeat(40), path: "src/combat/weapons.ts", hunk: HUNK,
      before: "Damage lands on the firing tick.", after: "Damage lands on the next tick.", sources: [], tests: [], proposed, time: TIME,
    };
  }, fixture("drift/expected-disputed.md"));
}

test("NEW-06: after the fixture run LASER-01 leads the short list with the model's reason", async () => {
  const dir = documented();
  const before = tree(dir);
  const model = await status(dir);
  assert.deepEqual(model.totals, { documents: 1, rules: { confirmed: 0, observed: 3, disputed: 0, awaitingReview: 0 } });
  assert.deepEqual(model.worthConfirming.map((r) => [r.ruleId, r.reason, r.signals]), [
    ["LASER-01", "Damage timing is a gameplay decision that the code alone cannot justify.", ["likely-decision", "public-interface"]],
    ["AUTOCANNON-01", "The cited code is a public interface.", ["public-interface"]],
  ]);
  const [laser] = model.worthConfirming;
  assert.deepEqual(laser!.evidence!.sources, [{ path: "src/combat/weapons.ts", lines: [14, 17], quote: "target.health -= LASER_DAMAGE;" }]);
  assert.deepEqual(laser!.examples, ["Given a laser hit on tick 42, target health drops by 10 on tick 42."]);
  assert.deepEqual([model.disputes, model.regressions, model.awaitingReview, model.handEdited, model.uncoveredPaths, model.lastSyncedCommit, model.problems], [[], [], [], [], null, null, []]);
  // The command prints what the function behind the inbox returns.
  assert.deepEqual(model, await loadReview(await resolveProject(dir)));
  assert.match((await run(dir, "status")).out, /^No disputes\.\n\nWorth confirming \(2\):\n  combat\.weapons#LASER-01 /);
  assert.deepEqual(tree(dir), before, "status writes nothing");
});

test("NEW-06: the list holds at most ten, hinted before untested, and leaves out rules with no reason", async () => {
  const ids = Array.from({ length: 14 }, (_, i) => `R-${String(i + 1).padStart(2, "0")}`);
  const dir = folder({ "specs/r.md": spec({ id: "r", body: `## Requirements\n${ids.map((id) => `- [${id}] {observed} Rule ${id}.\n`).join("")}` }) });
  const rules = Object.fromEntries(ids.map((id, i): [string, RuleEvidence] => [id, {
    origin: "document", commit: "unknown", time: null, model: "m", digest: digestText(`Rule ${id}.`), sources: [],
    tests: i < 2 ? [{ path: "a.test.ts", name: "t" }] : [], ...(i === 1 ? { confirm_hint: "A choice." } : {}),
  }]));
  put(dir, { [evidencePath("r")]: serializeEvidence({ schema: 1, document: "r", rules, rejected: [] }) });
  const list = (await status(dir)).worthConfirming;
  assert.equal(list.length, MAX_WORTH_CONFIRMING);
  assert.deepEqual(list.slice(0, 3).map((r) => r.ruleId), ["R-02", "R-03", "R-04"]);
  assert.equal(list[1]!.reason, "No covering test is recorded.");
});

test("REV-01, REV-02: a dispute is shown first, whole, with the three ways to resolve it", async () => {
  const dir = disputed();
  const { code, out } = await run(dir, "status");
  assert.equal(code, 0);
  assert.match(out, /^Disputes \(1\):\n  combat\.weapons#LASER-01/);
  for (const part of ["Before: Damage lands on the firing tick.", "After: Damage lands on the next tick.", "-  target.health -= LASER_DAMAGE;", `Proposed as combat.weapons#LASER-02: ${proposed.text}`, "src/combat/weapons.ts", "commit bbbbbbbbbbbb", "Provider requests: 0"]) {
    assert.ok(out.includes(part), part);
  }
  for (const way of ["--regression", "--intended", "--dismiss <reason>"]) assert.ok(out.includes(`speckeeper resolve ${LASER} ${way}`));
  assert.ok(out.indexOf("Disputes (1)") < out.indexOf("Worth confirming") && out.indexOf("Worth confirming") < out.indexOf("Rules by document"));
  const model = await status(dir);
  assert.deepEqual(model.totals.rules, { confirmed: 0, observed: 2, disputed: 1, awaitingReview: 0 });
  assert.equal(model.disputes[0]!.dispute!.hunk, HUNK);
  assert.deepEqual(model.disputes[0]!.dispute!.proposed, { address: "combat.weapons#LASER-02", ...proposed });
});

test("REV-06: disputes exit zero unless --strict; a known regression has its own list and still fails --strict", async () => {
  const strict = await run(disputed(), "status", "--strict");
  assert.equal(strict.code, 1);
  assert.match(strict.err, /1 disputed rule/);
  assert.match(strict.out, /^Disputes \(1\)/);
  const settled = disputed("regression");
  const model = await status(settled);
  assert.deepEqual([model.disputes.length, model.regressions.map((r) => r.address)], [0, [LASER]]);
  assert.equal((await run(settled, "status", "--strict")).code, 1);
  assert.equal((await run(documented(), "status", "--strict")).code, 0);
});

test("a dispute without evidence is still listed, and errors that may hide rules are named", async () => {
  const dir = disputed();
  put(dir, { [EVIDENCE]: "<<<<<<<\n", "specs/broken.md": "---\nnope" });
  const { code, value } = await json<ReviewModel>(dir, "status");
  assert.equal(code, 0);
  assert.deepEqual(value.disputes.map((d) => [d.address, d.dispute]), [[LASER, null]]);
  assert.deepEqual(value.problems.map((p) => p.path), [EVIDENCE, "specs/broken.md"]);
  assert.match((await run(dir, "status")).out, /What contradicts it is not recorded/);
});

test("REV-08: in full review every observed rule waits, and --strict passes once all are confirmed", async () => {
  const dir = documented();
  put(dir, { ".speckeeper/project.toml": 'schema = 1\nid = "demo"\nreview = "all"\n' });
  const model = await status(dir);
  assert.equal(model.reviewMode, "all");
  assert.deepEqual(model.awaitingReview.map((r) => r.ruleId), ["HIT-01", "LASER-01", "AUTOCANNON-01"]);
  assert.equal(model.totals.rules.awaitingReview, 3);
  assert.match((await run(dir, "status")).out, /Awaiting review \(3\)/);
  const strict = await run(dir, "status", "--strict");
  assert.equal(strict.code, 1);
  assert.match(strict.err, /3 rules awaiting review/);
  assert.equal((await run(dir, "confirm", "combat.weapons")).code, 0);
  assert.equal((await run(dir, "status", "--strict")).code, 0);
});

test("NEW-08: confirm gives expected-confirmed.md byte for byte on a file that is not committed", async () => {
  const dir = documented();
  const { code, out } = await run(dir, "confirm", LASER);
  assert.equal(code, 0, out);
  assert.equal(readText(dir, SPEC), fixture("document/expected-confirmed.md"));
  assert.match(out, /Files written:\n  specs\/combat\/weapons\.md\n[\s\S]*Rules confirmed:\n  combat\.weapons#LASER-01/);
  const { confirm_hint: _, ...rest } = fixtureEvidence(git(dir, "rev-parse", "HEAD").trim()).rules["LASER-01"]!;
  assert.deepEqual(evidenceOf(dir).rules["LASER-01"], rest, "sources, tests and the origin of the words stay");
  assert.equal((await run(dir, "check")).code, 0);
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");
  // Again is harmless.
  const again = await json<ConfirmReport>(dir, "confirm", LASER);
  assert.equal(again.code, 0);
  assert.equal(again.value.results[0]!.outcome, "already-confirmed");
  assert.equal(again.value.write.outcome, "unchanged");
});

test("NEW-08: confirming a whole document removes three markers in one write", async () => {
  const dir = documented();
  const writes: string[] = [];
  const report = await confirmRules(await resolveProject(dir), [{ address: "combat.weapons" }, { address: LASER }], { observe: (s, p) => void (s === "after-rename" && writes.push(p)) });
  assert.equal(report.ok, true);
  assert.deepEqual(writes, [SPEC, EVIDENCE]);
  assert.equal(readText(dir, SPEC), fixture("document/expected.md").replaceAll("{observed} ", ""));
  assert.equal(report.write.rules.confirmed.length, 3);
  assert.equal((await run(dir, "confirm", "combat.weapons")).code, 0, "nothing left to confirm is no failure");
});

test("confirm refuses what it cannot confirm, one by one, and exits 1", async () => {
  const dir = documented(undefined, fixture("drift/expected-disputed.md"));
  const { code, value } = await json<ConfirmReport>(dir, "confirm", LASER, "combat.weapons#NOPE-01", "nowhere#A-01", "combat.weapons#HIT-01");
  assert.equal(code, 1);
  assert.deepEqual(value.results.map((r) => r.outcome), ["refused", "refused", "refused", "confirmed"]);
  assert.match(value.results[0]!.message!, /speckeeper resolve combat\.weapons#LASER-01/);
  assert.match(readText(dir, SPEC), /- \[HIT-01\] A shot/);
  assert.equal((await run(dir, "confirm")).code, 2);
  assert.equal((await run(dir, "confirm", "Not An Address")).code, 2);

  // An accepted document needs an example per confirmed rule; one without does not hold up the rest.
  const accepted = folder({ "specs/a.md": spec({ id: "a", status: "accepted", body: "## Intent\nWhy.\n\n## Requirements\n- [A-01] {observed} One.\n- [B-01] {observed} Two.\n\n## Examples\n- [B-01] Given two.\n" }) });
  const partly = await json<ConfirmReport>(accepted, "confirm", "a", "--yes");
  assert.equal(partly.code, 1);
  assert.deepEqual(partly.value.results.map((r) => [r.address, r.outcome]), [["a#A-01", "refused"], ["a#B-01", "confirmed"]]);
  assert.match(readText(accepted, "specs/a.md"), /- \[B-01\] Two\./);
});

test("an action applies only to the words the person saw", async () => {
  const dir = documented();
  const project = await resolveProject(dir);
  const before = tree(dir);
  const report = await confirmRules(project, [{ address: LASER, expectText: "Something else." }]);
  assert.equal(report.results[0]!.outcome, "refused");
  assert.match(report.results[0]!.message!, /reworded/);
  assert.equal((await rejectRule(project, { address: LASER, expectText: "Something else." })).rejected, false);
  // Both got as far as the file, so each left a record of having failed, and nothing else.
  const { runs } = await listRuns(project);
  assert.deepEqual(runs.map((r) => [r.command, r.outcome, r.counts.filesWritten]), [["reject", "failed", 0], ["confirm", "failed", 0]]);
  await purgeLocal(project);
  assert.deepEqual(tree(dir), before);
  // Reworded while the write is going on: neither removed nor recorded as rejected.
  const raced = await rejectRule(project, { address: LASER }, {
    observe: (s, p) => {
      if (s === "before-rename" && p === SPEC) writeFileSync(join(dir, SPEC), before[SPEC]!.replace("on the tick it is fired", "at once"));
    },
  });
  assert.equal(raced.rejected, false);
  assert.match(readText(dir, SPEC), /LASER-01\] \{observed\} A laser hit applies its damage at once/);
  assert.deepEqual(evidenceOf(dir).rejected, []);
});

test("DOC-08: a reworded observed rule is reported and confirm removes its marker on request", async () => {
  const dir = documented(undefined, fixture("document/expected.md").replace("deals no damage.", "does no harm."));
  const model = await status(dir);
  assert.deepEqual(model.handEdited.map((r) => r.address), ["combat.weapons#HIT-01"]);
  assert.match((await run(dir, "status")).out, /Edited by hand and still marked observed \(1\)/);
  assert.equal((await run(dir, "confirm", "combat.weapons#HIT-01")).code, 0);
  assert.match(readText(dir, SPEC), /- \[HIT-01\] A shot that misses does no harm\./);
  const entry = evidenceOf(dir).rules["HIT-01"]!;
  // PLAN-02: the cited lines were read for the wording before; they are kept as what the rule replaced.
  assert.deepEqual([entry.origin, entry.model, entry.digest, entry.sources.length, entry.replaces?.sources.length], ["hand", null, digestText("A shot that misses does no harm."), 0, 1]);
  assert.match((await run(dir, "check")).out, /0 errors, 0 notes/);
  assert.deepEqual((await status(dir)).handEdited, []);
});

test("NEW-10, DOC-11: reject removes two lines and records the rule, whose ID is never used again", async () => {
  const dir = documented();
  const address = "combat.weapons#AUTOCANNON-01";
  const { code, value } = await json<RejectReport>(dir, "reject", address, "--reason", "Not a decision");
  assert.equal(code, 0);
  assert.equal(readText(dir, SPEC), fixture("document/expected.md").split("\n").filter((l) => !l.includes("AUTOCANNON")).join("\n"));
  assert.deepEqual(value.write.rules.removed, [address]);
  assert.equal(value.removed!.examples.length, 1);
  const file = evidenceOf(dir);
  assert.deepEqual(Object.keys(file.rules), ["HIT-01", "LASER-01"]);
  const [rejected, ...more] = file.rejected;
  assert.equal(more.length, 0);
  const cited = CODE["src/combat/weapons.ts"].split("\n").slice(18, 22).join("\n");
  assert.deepEqual({ ...rejected, time: null }, {
    id: "AUTOCANNON-01", digest: digestText("An autocannon hit applies its damage three ticks after it is fired."),
    sources: [{ path: "src/combat/weapons.ts", lines: [19, 22], digest: digestText(cited) }], reason: "Not a decision", time: null,
  });
  assert.equal((await run(dir, "check")).code, 0);
  assert.equal((await run(dir, "reject", address)).code, 1, "it is gone");

  // Allocation counts the rejected ID, for check --fix and for a run alike.
  put(dir, { [SPEC]: readText(dir, SPEC).replace("\n## Examples", "- [AUTOCANNON] Shells arc.\n\n## Examples") });
  assert.equal((await run(dir, "check", "--fix")).code, 0);
  assert.match(readText(dir, SPEC), /- \[AUTOCANNON-02\] Shells arc\./);
  const add = await applyChanges(await resolveProject(dir), { documents: [{ path: SPEC, steps: [{ operation: { op: "add", prefix: "AUTOCANNON", label: "observed", text: "New." } }] }] }, { command: "document", allowDirty: true });
  assert.deepEqual(add.rules.added, ["combat.weapons#AUTOCANNON-03"]);
  const reuse = await applyChanges(await resolveProject(dir), { documents: [{ path: SPEC, steps: [{ operation: { op: "add", id: "AUTOCANNON-01", label: "observed", text: "New." } }] }] }, { command: "document", allowDirty: true });
  assert.deepEqual(reuse.filesSkipped.map((f) => f.reason), ["duplicate-id"]);
});

test("NEW-10: reject refuses confirmed and disputed rules, documents and unknown rules, and a run cannot reject", async () => {
  const dir = documented(undefined, fixture("document/expected-confirmed.md"));
  const before = tree(dir);
  const { code, out } = await run(dir, "reject", LASER);
  assert.equal(code, 1);
  assert.match(out, /Not rejected: combat\.weapons#LASER-01: the rule is confirmed: a person decided on it/);
  assert.equal((await run(dir, "reject", "combat.weapons#NOPE-01")).code, 1);
  assert.equal((await run(dir, "reject", "combat.weapons")).code, 2);
  const tool = await applyChanges(await resolveProject(dir), { documents: [{ path: SPEC, steps: [{ operation: { op: "remove", id: "HIT-01" } }] }] }, { command: "sync", allowDirty: true });
  assert.deepEqual(tool.rules.skipped.map((s) => s.reason), ["human-decision"]);
  assert.deepEqual(tree(dir), before);
  assert.match((await run(disputed(), "reject", LASER)).out, /speckeeper resolve/);
});

test("DOC-11: a rejected rule stays rejected while its cited lines are unchanged", async () => {
  const dir = documented();
  assert.equal((await run(dir, "reject", "combat.weapons#AUTOCANNON-01")).code, 0);
  assert.equal((await run(dir, "reject", "combat.weapons#HIT-01")).code, 0);
  const file = evidenceOf(dir);
  const code = CODE["src/combat/weapons.ts"];
  const ask = (content: string | null, extra: object = {}) =>
    findRejection(file, { prefix: "AUTOCANNON", text: "An autocannon hit applies its damage three ticks after it is fired.", sources: [{ path: "src/combat/weapons.ts", lines: [19, 22] }], ...extra }, () => content)?.match ?? null;
  assert.equal(ask(code), "same-text");
  assert.equal(ask(code.replaceAll("\n", "\r\n")), "same-text");
  assert.equal(ask(code, { text: "Shells take three ticks." }), "same-lines");
  assert.equal(ask(code, { text: "Shells take three ticks.", prefix: "SHELL" }), null);
  // Another rule about lines that contain a rejected one's is not that rule.
  assert.equal(ask(code, { text: "A laser hit applies its damage at once.", prefix: "LASER", sources: [{ path: "src/combat/weapons.ts", lines: [14, 17] }] }), null);
  // Moved by an edit above, the lines are the same lines.
  assert.equal(ask(`// one\n// two\n${code}`, { sources: [{ path: "src/combat/weapons.ts", lines: [21, 24] }] }), "same-text");
  // Changed or gone, the question is open again.
  assert.equal(ask(code.replace("world.tick + AUTOCANNON_TRAVEL_TICKS", "world.tick + 9")), null);
  assert.equal(ask(null), null);
  assert.equal(findRejection(null, { prefix: "A", text: "x", sources: [] }, () => null), null);
});

test("rejecting a reworded rule also remembers the words a rerun would propose", async () => {
  const dir = documented(undefined, fixture("document/expected.md").replace("deals no damage.", "does no harm."));
  assert.equal((await run(dir, "reject", "combat.weapons#HIT-01")).code, 0);
  assert.deepEqual(evidenceOf(dir).rejected.map((r) => [r.id, r.digest]), [
    ["HIT-01", digestText("A shot that misses does no harm.")],
    ["HIT-01", digestText("A shot that misses deals no damage.")],
  ]);
});

test("cited lines come from the cited commit, and from the working tree only when the quote is still there", async () => {
  const dir = repository({ ...CODE, ".gitignore": "ignored.ts\n" });
  const commit = git(dir, "rev-parse", "HEAD").trim();
  const ref = { path: "src/combat/weapons.ts", lines: [16, 16] as [number, number], quote: "target.health -= LASER_DAMAGE;" };
  put(dir, { "src/combat/weapons.ts": "changed\n", "ignored.ts": "secret\n", ".env": "KEY=1\n" });
  const project = { projectRoot: dir, exclude: ["**/.env"] };
  const one = { lines: [1, 1] as [number, number], commit: "unknown" };
  assert.deepEqual(
    await readCitedLines(project, [
      { ...ref, commit }, { ...ref, commit: "c".repeat(40) }, { ...one, path: "src/combat/weapons.ts" },
      { ...one, path: "ignored.ts" }, { ...one, path: ".env" }, { ...ref, commit, lines: [900, 901] }, { ...ref, commit, path: "src/combat" },
    ]),
    [{ text: "  target.health -= LASER_DAMAGE;", commit }, null, { text: "changed", commit: null }, null, null, null, null],
  );
});

test("NEW-09, REV-05: context gives the rules for a path, intent and behavior apart, and claims nothing about tests", async () => {
  const dir = documented(undefined, fixture("document/expected-confirmed.md"));
  const commit = git(dir, "rev-parse", "HEAD").trim();
  const before = tree(dir);
  const { code, value } = await json<ContextReport>(dir, "context", "src/combat/weapons.ts");
  assert.equal(code, 0);
  const rules = value.documents.flatMap((d) => d.rules);
  assert.deepEqual(rules.map((r) => [r.address, r.label, r.standing, r.commit]), [
    ["combat.weapons#HIT-01", "observed", "behavior", commit],
    [LASER, "confirmed", "intent", commit],
    ["combat.weapons#AUTOCANNON-01", "observed", "behavior", commit],
  ]);
  const { out } = await run(dir, "context", "src/combat/weapons.ts");
  assert.ok(out.includes(`${LASER} [confirmed intent] A laser hit`));
  assert.ok(out.includes(`combat.weapons#AUTOCANNON-01 [observed behavior at commit ${commit.slice(0, 12)}] An autocannon`));
  assert.match(out, /Related test, not run: src\/combat\/weapons\.test\.ts "laser damages on the firing tick"/);
  assert.doesNotMatch(out, /pass/i);
  assert.deepEqual(tree(dir), before);
});

test("context reads directories, new files, paths from a subfolder, spec files and words", async () => {
  const dir = documented();
  put(dir, { ".speckeeper/project.toml": 'schema = 1\nid = "demo"\nexclude = ["src/combat/secret/**"]\n', "lib/x.ts": "" });
  const ask = async (cwd: string, ...args: string[]) => {
    const { code, value } = await json<ContextReport>(cwd, "context", ...args);
    assert.equal(code, 0);
    return { ids: value.documents.flatMap((d) => d.rules.map((r) => r.address.split("#")[1])), notes: value.notes };
  };
  const all = ["HIT-01", "LASER-01", "AUTOCANNON-01"];
  for (const path of ["src", "src/combat", "src/combat/new.ts", ".", SPEC, "specs/combat", join(dir, "src")]) assert.deepEqual((await ask(dir, path)).ids, all, path);
  assert.deepEqual((await ask(join(dir, "src"), "combat/weapons.ts")).ids, all);
  assert.deepEqual(await ask(dir, "lib/x.ts"), { ids: [], notes: ["no document covers lib/x.ts"] });
  assert.deepEqual(await ask(dir, "src/combat/secret/k.ts"), { ids: [], notes: ["src/combat/secret/k.ts is excluded in project.toml"] });
  assert.deepEqual((await ask(dir, "LASER", "tick")).ids, ["LASER-01"], "words must all occur");
  assert.deepEqual((await ask(dir, "three ticks")).ids, ["AUTOCANNON-01"]);
  assert.deepEqual((await ask(dir, LASER)).ids, ["LASER-01"]);
  assert.deepEqual((await ask(dir, "nothing-like-it")).ids, []);
  assert.equal((await run(dir, "context")).code, 2);
  assert.equal((await run(dir, "context", "../elsewhere/x")).code, 2);
});

test("NEW-07: new scaffolds a valid document once and refuses a taken ID or path", async () => {
  const dir = repository({ "src/x.ts": "1\n" });
  const { code, out } = await run(dir, "new", "combat.shields", "--paths", "src/shields/**");
  assert.equal(code, 0, out);
  assert.match(out, /Files written:\n  specs\/combat\/shields\.md/);
  const made = readText(dir, "specs/combat/shields.md");
  assert.equal(made, "---\nschema: 1\nid: combat.shields\nkind: behavior\nstatus: draft\ntitle: Shields\npaths:\n  - src/shields/**\n---\n\n## Intent\n\n## Requirements\n\n## Examples\n");
  put(dir, { "specs/combat/shields.md": made.replace("## Requirements\n", "## Requirements\n- [SHIELD] Shields absorb damage before health.\n") });
  assert.equal((await run(dir, "check", "--fix")).code, 0);
  assert.match(readText(dir, "specs/combat/shields.md"), /- \[SHIELD-01\] Shields/);

  const before = tree(dir);
  assert.equal((await run(dir, "new", "combat.shields")).code, 1);
  put(dir, { "specs/a/b.md": spec({ id: "other", body: "" }), "specs/moved.md": spec({ id: "x.y", body: "" }) });
  const taken = await json<{ ok: boolean; message: string }>(dir, "new", "a.b");
  assert.deepEqual([taken.code, taken.value.ok, taken.value.message], [1, false, "the file already exists"]);
  assert.match((await run(dir, "new", "x.y")).err, /taken by specs\/moved\.md/);
  assert.equal((await run(dir, "new", "Bad Id")).code, 2);
  assert.equal(readText(dir, "specs/combat/shields.md"), before["specs/combat/shields.md"]);
});

test("--dry-run writes nothing, and without Git a person has to agree", async () => {
  const dir = documented();
  const before = tree(dir);
  for (const args of [["confirm", "combat.weapons"], ["reject", LASER], ["new", "x"]]) {
    const { code, out } = await run(dir, ...args, "--dry-run");
    assert.equal(code, 0);
    assert.match(out, /^(Would remove:[\s\S]*)?--- /m);
    assert.match(out, /Files that would be written:/);
    assert.deepEqual(tree(dir), before);
  }
  const plain = folder({ ...CODE, [SPEC]: before[SPEC]! });
  for (const args of [["confirm", LASER], ["reject", LASER], ["new", "x"]]) assert.equal((await run(plain, ...args)).code, 1);
  assert.equal(readText(plain, SPEC), before[SPEC]);
  assert.equal((await run(plain, "confirm", LASER, "--yes")).code, 0);
  assert.equal(readText(plain, SPEC), fixture("document/expected-confirmed.md"));
});

test("reject works on a committed spec too, and git checkout brings the rule back", async () => {
  const dir = documented();
  commitAll(dir);
  assert.equal((await run(dir, "reject", LASER)).code, 0);
  git(dir, "checkout", "specs");
  assert.equal(readText(dir, SPEC), fixture("document/expected.md"));
  assert.equal((await run(dir, "check", "--fix")).code, 0);
});
