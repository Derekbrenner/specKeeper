/**
 * Edit then confirm (UI-04) and the review-mode setting: the helpers and their
 * command-line surface. The workspace routes over them are tested in
 * test/server/inbox.test.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { editAndConfirmRule, setReviewMode } from "../src/review/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { AUTOCANNON, EVIDENCE, HIT, LASER, PROJECT_TOML, SPEC, documented, evidenceOf, fixtureText } from "./documented.ts";
import { commitAll, readText, run } from "./temp.ts";

const OLD = "A shot that misses deals no damage.";
const NEW = "A shot that misses its target deals no damage.";

test("edit then confirm rewords the rule and removes its marker in one write, keeping its ID and example, with its cited lines kept as those of the wording before", async () => {
  const dir = documented();
  const before = evidenceOf(dir).rules["HIT-01"]!;
  const report = await editAndConfirmRule(await resolveProject(dir), { address: HIT, text: NEW, expectText: OLD }, { yes: true });
  assert.equal(report.ok, true);
  assert.equal(report.outcome, "confirmed");
  assert.deepEqual(report.reworded, { before: OLD, after: NEW });
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md").replace(`- [HIT-01] {observed} ${OLD}`, `- [HIT-01] ${NEW}`));
  const after = evidenceOf(dir).rules["HIT-01"]!;
  assert.equal(after.origin, "hand");
  // PLAN-02: the lines were cited for the wording before, so they are kept as what the rule replaced and the rule cites nothing.
  assert.deepEqual(after.sources, []);
  assert.deepEqual([after.replaces?.id, after.replaces?.text, after.replaces?.sources], ["HIT-01", OLD, before.sources]);
  // The other rules are as they were.
  assert.equal(evidenceOf(dir).rules["LASER-01"]!.origin, "document");
  assert.match(readText(dir, SPEC), /- \[LASER-01\] \{observed\} /);
  const { runs } = await listRuns({ projectRoot: dir, specRoot: "specs" });
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.command, "confirm");
});

test("an edit is refused, with nothing written, when the rule no longer reads as the person saw it", async () => {
  const dir = documented();
  const spec = readText(dir, SPEC);
  const evidence = readText(dir, EVIDENCE);
  const report = await editAndConfirmRule(await resolveProject(dir), { address: HIT, text: NEW, expectText: "A shot that misses deals half damage." }, { yes: true });
  assert.equal(report.ok, false);
  assert.equal(report.outcome, "refused");
  assert.ok(report.message);
  assert.equal(report.reworded, null);
  assert.equal(readText(dir, SPEC), spec);
  assert.equal(readText(dir, EVIDENCE), evidence);
});

test("an edit is refused for wording that is not one line of rule text, a document address and a confirmed rule", async () => {
  const dir = documented();
  const project = await resolveProject(dir);
  const spec = readText(dir, SPEC);
  for (const text of ["", "two\nlines", "{observed} sneaks a marker in"]) {
    const report = await editAndConfirmRule(project, { address: HIT, text }, { yes: true });
    assert.equal(report.outcome, "refused", JSON.stringify(text));
  }
  assert.equal((await editAndConfirmRule(project, { address: "combat.weapons", text: NEW }, { yes: true })).outcome, "refused");
  assert.equal(readText(dir, SPEC), spec);

  assert.equal((await editAndConfirmRule(project, { address: HIT, text: NEW }, { yes: true })).outcome, "confirmed");
  const again = await editAndConfirmRule(project, { address: HIT, text: "Another wording." }, { yes: true });
  assert.equal(again.outcome, "refused");
  assert.match(readText(dir, SPEC), /- \[HIT-01\] A shot that misses its target deals no damage\.\n/);
});

test("a dry run of an edit reports the outcome and writes nothing", async () => {
  const dir = documented();
  const spec = readText(dir, SPEC);
  const report = await editAndConfirmRule(await resolveProject(dir), { address: HIT, text: NEW }, { dryRun: true });
  assert.equal(report.outcome, "confirmed");
  assert.equal(readText(dir, SPEC), spec);
});

test("confirm --text rewords one rule from the command line", async () => {
  const dir = documented();
  const done = await run(dir, "confirm", HIT, "--text", NEW, "--yes", "--json");
  assert.equal(done.code, 0, done.err);
  const report = JSON.parse(done.out);
  assert.equal(report.command, "confirm");
  assert.equal(report.outcome, "confirmed");
  assert.deepEqual(report.reworded, { before: OLD, after: NEW });
  assert.match(readText(dir, SPEC), /- \[HIT-01\] A shot that misses its target deals no damage\.\n/);

  // One rule exactly: neither a document nor two rules.
  assert.equal((await run(dir, "confirm", "combat.weapons", "--text", NEW, "--yes")).code, 2);
  assert.equal((await run(dir, "confirm", LASER, AUTOCANNON, "--text", NEW, "--yes")).code, 2);
  // A refusal is said in words and fails the command.
  const refused = await run(dir, "confirm", HIT, "--text", "Yet another wording.", "--yes");
  assert.notEqual(refused.code, 0);
  assert.match(refused.out + refused.err, /HIT-01/);
});

test("the review mode is set by a checked rewrite of project.toml that keeps everything else", async () => {
  const toml = `${PROJECT_TOML}# kept comment\nexclude = ["secrets/**"]\n`;
  const dir = documented({ files: { ".speckeeper/project.toml": toml } });
  commitAll(dir);
  const at = { projectRoot: dir, specRoot: "specs" };
  const first = await setReviewMode(at, "all");
  assert.deepEqual(first, { command: "review", ok: true, mode: "all", previous: "exceptions", changed: true });
  const written = readText(dir, ".speckeeper/project.toml");
  assert.match(written, /^review = "all"$/m);
  assert.ok(written.includes("# kept comment") && written.includes('exclude = ["secrets/**"]'));
  assert.equal((await resolveProject(dir)).reviewMode, "all");

  assert.equal((await setReviewMode(at, "all")).changed, false);
  assert.equal(readText(dir, ".speckeeper/project.toml"), written);
  const back = await setReviewMode(at, "exceptions", { dryRun: true });
  assert.equal(back.changed, true);
  assert.equal(readText(dir, ".speckeeper/project.toml"), written);
  await setReviewMode(at, "exceptions");
  assert.match(readText(dir, ".speckeeper/project.toml"), /^review = "exceptions"$/m);
  assert.equal((readText(dir, ".speckeeper/project.toml").match(/^review =/gm) ?? []).length, 1);
});

test("the review mode is not set where there is no project.toml", async () => {
  await assert.rejects(setReviewMode({ projectRoot: documented(), specRoot: "specs" }, "all"), /speckeeper init/);
});
