/**
 * Whether a cited test still says what its rule says (CHECK-01 to CHECK-05,
 * CHECK-07). Answers are recorded; no model is ever called and no test of the
 * throwaway projects is ever run.
 */
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addRequirements, moveRequirements } from "../src/authoring/index.ts";
import { RECHECK_MODEL, agreedBlock, dismissCheck, loadTestPairs, pairPhrase, recheckTests, testBlock } from "../src/checks/index.ts";
import type { RecheckReport, TestPair } from "../src/checks/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { recheckCommand } from "../src/cli/recheck.ts";
import { loadEvidence } from "../src/evidence/index.ts";
import { REPLAY_VARIABLE, openModel } from "../src/model/index.ts";
import type { Project } from "../src/project/index.ts";
import { addRequirement, copyRequirements, markImplemented, rewordRequirement } from "../src/requirements/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { commitAll, folder, readText, repository } from "./temp.ts";

// ---------------------------------------------------------------------------
// Where a test begins and ends
// ---------------------------------------------------------------------------

const linesOf = (content: string, name: string): unknown => {
  const block = testBlock(content, name);
  return block === null ? null : block.wholeFile ? "whole file" : block.ranges;
};

test("CHECK-01: a JavaScript test is its own call, whatever is around it", () => {
  const js = [
    'import { test } from "node:test";', // 1
    'describe("weapons", () => {', // 2
    '  test("laser damages", () => {', // 3
    "    const text = `", // 4
    "not indented )", // 5
    "`;", // 6
    '    assert.equal(hit(30), 20); // it\'s ten', // 7
    "  });", // 8
    "", // 9
    '  test("laser damages twice", () => {', // 10
    "    assert.equal(hit(20), 10);", // 11
    "  });", // 12
    "  test.each([", // 13
    "    [1, 10],", // 14
    '  ])("cannon %i", (shots, damage) => {', // 15
    "    expect(fire(shots)).toBe(damage);", // 16
    "  });", // 17
    "  it(", // 18
    '    "reloads",', // 19
    "    () => { expect(reload()).toBe(6); },", // 20
    "  );", // 21
    "});", // 22
    "",
  ].join("\n");
  assert.deepEqual(linesOf(js, "laser damages"), [[3, 8]]);
  assert.deepEqual(linesOf(js, "laser damages twice"), [[10, 12]]);
  assert.deepEqual(linesOf(js, "cannon %i"), [[13, 17]]);
  assert.deepEqual(linesOf(js, "reloads"), [[18, 21]]);
  assert.equal(linesOf(js, "shield"), null);
  // The same lines whatever the line endings.
  assert.equal(testBlock(js.replaceAll("\n", "\r\n"), "laser damages")!.text, testBlock(js, "laser damages")!.text);
  // A name with an escaped quote is found as the evidence has it.
  assert.deepEqual(linesOf("test('it\\'s hit', () => {\n  ok();\n});\nother();\n", "it's hit"), [[1, 3]]);
});

test("CHECK-01: a Python test is its indented body, with its decorators", () => {
  const python = [
    "import pytest", // 1
    "", // 2
    "class TestLaser:", // 3
    '    @pytest.mark.parametrize("health, left", [', // 4
    "        (30, 20),", // 5
    "    ])", // 6
    "    @slow", // 7
    "    def test_laser(self, health, left):", // 8
    '        """Text', // 9
    "at the margin.", // 10
    '        """', // 11
    "", // 12
    "# a comment at the margin", // 13
    "        assert hit(health) == left", // 14
    "", // 15
    "    def test_laser_twice(self):", // 16
    "        assert hit(hit(30)) == 10", // 17
    "",
  ].join("\n");
  assert.deepEqual(linesOf(python, "test_laser"), [[4, 14]]);
  assert.deepEqual(linesOf(python, "test_laser_twice"), [[16, 17]]);
});

test("CHECK-01: tests closed by `end`, by a brace on its own line, and in Go and Rust", () => {
  const ruby = ["describe Laser do", '  it "damages at once" do', "    expect(hit(30)).to eq(20)", "  end", "", '  it "misses" do |shot|', "    expect(shot).to be_nil", "  rescue Lost", "    flunk", "  end", "end", ""].join("\n");
  assert.deepEqual(linesOf(ruby, "damages at once"), [[2, 4]]);
  assert.deepEqual(linesOf(ruby, "misses"), [[6, 10]]);
  const csharp = ["class LaserTests", "{", "    [Theory]", "    [InlineData(30, 20)]", "    public void Laser_Damages(int health, int left)", "    {", "        Assert.Equal(left, Hit(health));", "    }", "", "    [Fact]", "    public void Laser_Misses()", "    {", "    }", "}", ""].join("\n");
  assert.deepEqual(linesOf(csharp, "Laser_Damages"), [[3, 8]]);
  assert.deepEqual(linesOf(csharp, "Laser_Misses"), [[10, 13]]);
  const go = ["func TestLaser(t *testing.T) {", '\tt.Run("at once", func(t *testing.T) {', "\t\tif hit(30) != 20 {", "\t\t\tt.Fail()", "\t\t}", "\t})", "\thelper(t)", "}", "", "func TestMiss(t *testing.T) {", "}", ""].join("\n");
  assert.deepEqual(linesOf(go, "TestLaser"), [[1, 8]]);
  assert.deepEqual(linesOf(go, "at once"), [[2, 6]]);
  const rust = ["#[test]", "fn laser_damages() {", "    assert_eq!(hit(30), 20);", "}", "#[test]", "fn laser_misses() {}", ""].join("\n");
  assert.deepEqual(linesOf(rust, "laser_damages"), [[1, 4]]);
});

test("CHECK-01: a test that cannot be told apart is its whole file", () => {
  // The name is a row of a table, the brackets never balance, and the name is only part of a title.
  assert.equal(linesOf('const cases = [\n  { name: "laser", left: 20 },\n];\nrun(cases);\n', "laser"), "whole file");
  assert.equal(linesOf('test("laser", () => {\n  match(/[(]/);\n', "laser"), "whole file");
  assert.equal(linesOf('test("a laser hit", () => {});\n', "laser"), "whole file");
  // Two tests of one name are both looked at.
  assert.deepEqual(linesOf('test("laser", () => {\n  a();\n});\nother();\ntest("laser", () => {\n  b();\n});\n', "laser"), [[1, 3], [5, 7]]);
});

// ---------------------------------------------------------------------------
// Pairs
// ---------------------------------------------------------------------------

const LASER = "combat.weapons#LASER-01";
const CANNON = "combat.weapons#CANNON-01";
const SPEC = "specs/combat/weapons.md";
const EVIDENCE = ".speckeeper/evidence/combat.weapons.json";
const CODE = "src/laser.js";
const TESTS = "test/laser.test.js";
const LASER_TEST = "laser damages on the firing tick";
const CANNON_TEST = "a reload gives 6 shots";
const TEST_CODE = [
  `test("${LASER_TEST}", () => {`,
  "  const target = { health: 30 };",
  "  hit(target);",
  "  assert.equal(target.health, 20);",
  "});",
  "",
  `test("${CANNON_TEST}", () => {`,
  "  assert.equal(reload().shots, 6);",
  "});",
  "",
].join("\n");
const NOW = (): Date => new Date("2026-03-04T05:06:07.000Z");

/** Confirmed LASER-01 and observed CANNON-01, each citing code and one test of the same file. */
async function cited(config = ""): Promise<{ dir: string; project: Project }> {
  const dir = repository({ [CODE]: "export const DAMAGE = 10;\nexport const SHOTS = 6;\n", [TESTS]: TEST_CODE, ".speckeeper/project.toml": `schema = 1\nid = "game"\n${config}`, ".gitignore": ".speckeeper/local/\n" });
  const project = await resolveProject(dir);
  assert.equal((await addRequirement(project, { document: "combat.weapons", prefix: "LASER", text: "A laser hit deals 10 damage.", examples: ["A target with 30 health has 20 after one hit."], paths: ["src/**"] }, { yes: true })).ok, true);
  assert.equal((await markImplemented(project, { address: LASER, code: [{ path: CODE, lines: [1, 1], quote: "DAMAGE = 10" }], tests: [{ path: TESTS, name: LASER_TEST }] }, { yes: true })).ok, true);
  const observed = await addRequirements(project, { document: "combat.weapons", basis: "code", requirements: [{ prefix: "CANNON", text: "Reloading gives a cannon 6 shots.", examples: ["An empty cannon has 6 shots after a reload."], code: [{ path: CODE, lines: [2, 2], quote: "SHOTS = 6" }], tests: [{ path: TESTS, name: CANNON_TEST }] }] }, { acting: { via: "agent", tool: "test" }, allowDirty: true });
  assert.equal(observed.ok, true);
  commitAll(dir);
  return { dir, project };
}

const edit = (dir: string, path: string, from: string, to: string): void => {
  const text = readText(dir, path);
  assert.ok(text.includes(from), `${path} holds ${from}`);
  writeFileSync(join(dir, path), text.replace(from, to));
};
const answer = (pair: number, verdict: string, line: number, quote: string, reason = "It compares the health left."): object => ({ pair, verdict, evidence: [{ lines: [line, line], quote }], reason });
const HOLDS = answer(1, "still-checks", 4, "assert.equal(target.health, 20);");
const CANNON_HOLDS = answer(2, "still-checks", 8, "assert.equal(reload().shots, 6);");
const env = (...responses: (readonly object[])[]): NodeJS.ProcessEnv => {
  const dir = folder({ "answer.json": JSON.stringify(responses.map((answers) => ({ answers }))) });
  return { ...process.env, [REPLAY_VARIABLE]: join(dir, "answer.json") };
};
/** An environment whose recording does not exist: asking anything fails. */
const SILENT = { ...process.env, [REPLAY_VARIABLE]: "/nonexistent/none.json" };
const recheck = (project: Project, answers: readonly object[], more: object = {}): Promise<RecheckReport> => recheckTests(project, { yes: true, now: NOW, env: env(answers), ...more });
const pairOf = async (project: Project, address: string): Promise<TestPair> => (await loadTestPairs(project)).find((p) => p.address === address)!;
const states = async (project: Project): Promise<string[]> => [(await pairOf(project, LASER)).state, (await pairOf(project, CANNON)).state];
const entry = async (project: Project, id: string, document = "combat.weapons") => {
  const file = (await loadEvidence(project.projectRoot)).get(document)!;
  assert.ok(file.ok);
  return file.file.rules[id]!;
};
/** Both pairs compared and found to agree. */
async function compared(config = ""): Promise<{ dir: string; project: Project }> {
  const made = await cited(config);
  const report = await recheck(made.project, [HOLDS, CANNON_HOLDS], { targets: ["combat.weapons"] });
  assert.deepEqual([report.outcome, report.results.map((r) => r.result)], ["rechecked", ["still-checks", "still-checks"]]);
  return made;
}

test("CHECK-01: a comparison records digests of the rule, its examples and the test, and the day, the same in every clone", async () => {
  const [one, two] = [await compared(), await compared()];
  const { checks } = await entry(one.project, "LASER-01");
  const pair = await pairOf(one.project, LASER);
  assert.deepEqual(checks, [{ path: TESTS, name: LASER_TEST, rule: pair.digests.rule, examples: pair.digests.examples, test: pair.digests.test, day: "2026-03-04", model: "replay", result: "still-checks" }]);
  assert.deepEqual((await entry(two.project, "LASER-01")).checks, checks);
  const text = readText(one.dir, EVIDENCE);
  for (const secret of [one.dir, "assert.equal", "const target"]) assert.equal(text.includes(secret), false, secret);
});

test("CHECK-07: a pair that was never compared shows as never checked, and nothing is sent or written until someone asks", async () => {
  const { dir, project } = await cited();
  const before = readText(dir, EVIDENCE);
  assert.equal(before.includes("checks"), false);
  assert.deepEqual(await states(project), ["never-checked", "never-checked"]);
  const runs = (await listRuns(project)).runs.length;
  const quiet = await recheckTests(project, { yes: true, env: SILENT });
  assert.deepEqual([quiet.outcome, quiet.ok, quiet.runId, quiet.neverChecked], ["nothing-to-check", true, null, 2]);
  // An edit does not make it due either: there is nothing it differs from.
  edit(dir, TESTS, "health, 20", "health, 18");
  assert.equal((await recheckTests(project, { yes: true, env: SILENT })).outcome, "nothing-to-check");
  assert.equal((await pairOf(project, LASER)).state, "never-checked");
  assert.deepEqual([(await listRuns(project)).runs.length, readText(dir, EVIDENCE)], [runs, before]);
  const asked = await recheckTests(project, { targets: [LASER], offline: true });
  assert.deepEqual([asked.outcome, asked.plan?.pairs.map((p) => p.address), asked.usage], ["offline", [LASER], null]);
});

test("CHECK-02: a change to the rule, its examples or the test itself needs a recheck, and one to another test in the file does not", async () => {
  const { dir, project } = await compared();
  assert.deepEqual(await states(project), ["still-checks", "still-checks"]);
  // Lines added above only move the test.
  edit(dir, TESTS, "", "// Weapons.\n\n");
  assert.deepEqual(await states(project), ["still-checks", "still-checks"]);
  edit(dir, TESTS, "health, 20", "health, 18");
  assert.deepEqual(await states(project), ["needs-recheck", "still-checks"]);
  assert.equal(pairPhrase(await pairOf(project, LASER)), "needs a recheck: the test changed since 2026-03-04");
  edit(dir, SPEC, "An empty cannon has 6", "Any cannon has 6");
  assert.deepEqual((await pairOf(project, CANNON)).changed, ["examples"]);
  edit(dir, SPEC, "gives a cannon 6 shots.", "gives any cannon 6 shots.");
  assert.deepEqual((await pairOf(project, CANNON)).changed, ["rule", "examples"]);
  // Put back, they agree again without asking anyone.
  edit(dir, TESTS, "health, 18", "health, 20");
  assert.equal((await pairOf(project, LASER)).state, "still-checks");
});

test("CHECK-03: only the test's own lines go out, and an answer that quotes them wrongly is dropped", async () => {
  const { dir, project } = await compared();
  edit(dir, TESTS, "health, 20", "health, 18");
  const before = readText(dir, EVIDENCE);
  const offline = await recheckTests(project, { offline: true });
  assert.deepEqual(offline.preview?.items.map((i) => [i.path, i.lines]), [[TESTS, [1, 5]], ["rules of combat.weapons", null]]);
  for (const [bad, why] of [
    [answer(1, "no-longer", 4, "assert.equal(target.health, 17);"), /quote is not in test\/laser\.test\.js:4-4/],
    [answer(1, "still-checks", 8, "assert.equal(reload().shots, 6);"), /not a range of lines in the test/],
    [answer(1, "still-checks", 1, LASER_TEST), /only the test's name/],
  ] as const) {
    const report = await recheck(project, [bad]);
    assert.equal(report.results[0]!.result, "rejected");
    assert.match(report.results[0]!.reason, why);
    assert.equal((await pairOf(project, LASER)).state, "needs-recheck");
  }
  const silent = await recheck(project, []);
  assert.deepEqual(silent.results.map((r) => [r.result, r.reason]), [["not-looked-at", "the model gave no answer for it"]]);
  assert.equal(readText(dir, EVIDENCE), before);

  const report = await recheck(project, [answer(1, "no-longer", 4, "assert.equal(target.health, 18);", "It expects 12 damage.")]);
  assert.deepEqual([report.results[0]!.result, report.results[0]!.reason], ["no-longer", "It expects 12 damage."]);
  const check = (await entry(project, "LASER-01")).checks![0]!;
  assert.deepEqual([check.result, check.reason, check.quotes], ["no-longer", "It expects 12 damage.", [{ lines: [4, 4], quote: "assert.equal(target.health, 18);" }]]);
});

test("CHECK-04: a renamed variable clears itself; a finding waits until the test changes, and Git has the test before", async () => {
  const { dir, project } = await compared();
  const agreed = (await pairOf(project, LASER)).digests.test;
  edit(dir, TESTS, "  const target = { health: 30 };\n  hit(target);\n  assert.equal(target.health, 20);", "  const foe = { health: 30 };\n  hit(foe);\n  assert.equal(foe.health, 20);");
  commitAll(dir);
  await recheck(project, [answer(1, "still-checks", 4, "assert.equal(foe.health, 20);")]);
  assert.equal((await pairOf(project, LASER)).state, "still-checks");

  edit(dir, TESTS, "  assert.equal(foe.health, 20);\n", "");
  await recheck(project, [answer(1, "no-longer", 3, "hit(foe);", "It asserts nothing.")]);
  const waiting = await pairOf(project, LASER);
  assert.equal(waiting.state, "no-longer");
  const before = await agreedBlock(project, waiting);
  assert.match(before!.block.text, /assert\.equal\(foe\.health, 20\)/);
  assert.match(before!.commit!, /^[0-9a-f]{40}$/);
  assert.notEqual(waiting.record!.agreed, agreed);
  // It waits: no further recheck is due, and nothing is sent for it.
  assert.equal((await recheckTests(project, { yes: true, env: SILENT })).outcome, "nothing-to-check");
  edit(dir, TESTS, "  hit(foe);\n", "  hit(foe);\n  assert.equal(foe.health, 20);\n");
  assert.equal((await pairOf(project, LASER)).state, "needs-recheck");
});

test("CHECK-04: a person dismisses a finding with a reason, which holds until the rule or the test changes", async () => {
  const { dir, project } = await compared();
  edit(dir, TESTS, "assert.equal(target.health, 20)", "check(target)");
  await recheck(project, [answer(1, "cannot-tell", 4, "check(target)", "What it expects is in a helper.")]);
  assert.equal((await pairOf(project, LASER)).state, "cannot-tell");
  const spec = readText(dir, SPEC);
  assert.match((await dismissCheck(project, { address: LASER, reason: " " })).message!, /one line of text/);
  assert.match((await dismissCheck(project, { address: CANNON, reason: "fine" })).message!, /no finding/);
  const stale = await dismissCheck(project, { address: LASER, reason: "fine", expect: { rule: "a", examples: "b", test: "c" } });
  assert.deepEqual([stale.ok, stale.message], [false, "the rule or the test changed since you read this finding; look at it again"]);

  let out = "";
  const io = { cwd: dir, stdout: (t: string) => void (out += t), stderr: () => {} };
  assert.equal(await recheckCommand.run([LASER, "--dismiss", "the helper compares the health"], io), 0);
  assert.match(out, /Dismissed the finding about combat\.weapons#LASER-01/);
  const pair = await pairOf(project, LASER);
  assert.equal(pair.state, "dismissed");
  assert.equal(pair.record!.dismissed!.reason, "the helper compares the health");
  assert.equal(readText(dir, SPEC), spec);
  edit(dir, TESTS, "check(target)", "check(target, 1)");
  assert.equal((await pairOf(project, LASER)).state, "needs-recheck");
  // What the person accepted is what a later finding is shown against.
  await recheck(project, [answer(1, "cannot-tell", 4, "check(target, 1)")]);
  assert.equal((await pairOf(project, LASER)).record!.agreed, pair.digests.test);
});

test("CHECK-05: a recheck runs no test and changes only the evidence, and never says that a test passes", async () => {
  const { dir, project } = await cited();
  // It would leave a file behind if anything ran it.
  edit(dir, TESTS, `test("${LASER_TEST}"`, `require("fs").writeFileSync(${JSON.stringify(join(dir, "ran"))}, "");\ntest("${LASER_TEST}"`);
  commitAll(dir);
  const files = [SPEC, TESTS, CODE].map((f) => readText(dir, f));
  let [out, err] = ["", ""];
  const io = { cwd: dir, stdout: (t: string) => void (out += t), stderr: (t: string) => void (err += t), env: env([answer(1, "still-checks", 5, "assert.equal(target.health, 20);")]) };
  assert.equal(await recheckCommand.run([LASER, "--yes"], io), 0);
  assert.equal(existsSync(join(dir, "ran")), false);
  assert.deepEqual([SPEC, TESTS, CODE].map((f) => readText(dir, f)), files);
  assert.equal(pairPhrase(await pairOf(project, LASER)), "test still checks this rule (not run)");
  assert.match(out, /Test still checks this rule \(not run\)/);
  assert.match(out, /Wrote: \.speckeeper\/evidence\/combat\.weapons\.json/);
  assert.match(out, /1 test was never checked/);
  assert.doesNotMatch(out + err, /\bpass(es|ed|ing)?\b/i);
});

test("nothing goes out without consent, and a run can be dry, paused or stopped", async () => {
  const { dir, project } = await compared('[model]\nname = "opus"\n');
  edit(dir, TESTS, "health, 20", "health, 18");
  const before = readText(dir, EVIDENCE);
  assert.equal(RECHECK_MODEL, "sonnet");
  assert.equal(openModel(project, { offline: true }).model, "opus");
  assert.equal((await recheckTests(project, { offline: true })).model, "sonnet");
  assert.equal((await recheckTests(project, { offline: true, model: "opus" })).model, "opus");
  assert.equal((await recheckTests(project, { env: env([]) })).outcome, "declined");
  const paused = await recheckTests(project, { env: env([]) }, { approve: async () => ({ pause: "the daily limit is reached" }) });
  assert.deepEqual([paused.outcome, paused.reason, paused.usage], ["paused", "the daily limit is reached", null]);
  assert.equal((await recheck(project, [], { signal: AbortSignal.abort() })).outcome, "cancelled");
  const dry = await recheck(project, [answer(1, "no-longer", 4, "assert.equal(target.health, 18);")], { dryRun: true });
  assert.deepEqual([dry.outcome, dry.results[0]!.result, dry.filesWritten], ["dry-run", "no-longer", []]);
  assert.equal(readText(dir, EVIDENCE), before);
});

test("a list of pairs can be given, and no request goes out that could exceed the spend limit", async () => {
  const { project } = await cited();
  const pairs = [{ address: LASER, path: TESTS, name: LASER_TEST }, { address: LASER, path: TESTS, name: "gone" }];
  const tight = await recheckTests(project, { yes: true, env: SILENT, pairs, spendLimitUsd: 0.0001 });
  assert.equal(tight.outcome, "not-analyzed");
  assert.match(tight.results[0]!.reason, /spend limit of \$0\.0001 would be exceeded/);
  const unknown = await recheckTests(project, { yes: true, env: SILENT, pairs, spendLimitUsd: 5, model: "some-model" });
  assert.match(unknown.results[0]!.reason, /price of some-model is not known/);
  const report = await recheck(project, [HOLDS], { pairs, spendLimitUsd: 5 });
  assert.deepEqual(report.results.map((r) => [r.name, r.result]), [[LASER_TEST, "still-checks"], ["gone", "not-looked-at"]]);
  assert.deepEqual(await states(project), ["still-checks", "never-checked"]);
});

test("an excluded or missing test is not read, and a secret in one is not sent or recorded", async () => {
  const { dir } = await cited();
  writeFileSync(join(dir, ".speckeeper/project.toml"), `schema = 1\nid = "game"\nexclude = ["${TESTS}"]\n`);
  const excluded = await resolveProject(dir);
  assert.deepEqual(await states(excluded), ["unreadable", "unreadable"]);
  const report = await recheckTests(excluded, { yes: true, env: SILENT, targets: [LASER] });
  assert.deepEqual([report.outcome, report.preview?.items.length], ["not-analyzed", 0]);
  assert.match(report.results[0]!.reason, /project\.toml excludes it/);

  writeFileSync(join(dir, ".speckeeper/project.toml"), 'schema = 1\nid = "game"\n[redact]\nenv = ["GAME_TOKEN"]\n');
  edit(dir, TESTS, "  hit(target);", '  hit(target, "tok-4711-abcdef");');
  const secret = await resolveProject(dir);
  const sent = await recheckTests(secret, { yes: true, now: NOW, targets: [LASER], env: { ...env([answer(1, "cannot-tell", 3, 'hit(target, "[redacted]");', "It sends tok-4711-abcdef.")]), GAME_TOKEN: "tok-4711-abcdef" } });
  assert.deepEqual([sent.preview?.items[0]!.redactions, sent.results[0]!.result], [1, "cannot-tell"]);
  assert.equal(readText(dir, EVIDENCE).includes("tok-4711"), false);
  rmSync(join(dir, TESTS));
  assert.equal((await pairOf(secret, LASER)).state, "unreadable");
});

test("a rule that is moved keeps its comparison, one that is reworded needs a recheck, and a copy has none", async () => {
  const { dir, project } = await compared();
  assert.equal((await addRequirement(project, { document: "combat.beams", prefix: "BEAM", text: "Beams are red.", examples: ["A laser is red."] }, { yes: true })).ok, true);
  const moved = await moveRequirements(project, { addresses: [CANNON], to: "combat.beams" }, { allowDirty: true });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal((await loadTestPairs(project)).find((p) => p.name === CANNON_TEST)!.state, "still-checks");

  // A reworded decision cites nothing until it is built again (PLAN-01); the same test cited for it is then due.
  const reworded = await rewordRequirement(project, { address: LASER, text: "A laser hit deals 12 damage.", examples: ["A target with 30 health has 18 after one hit."] });
  const address = reworded.replacement!.address;
  assert.equal(await pairOf(project, address), undefined);
  assert.equal((await markImplemented(project, { address, code: [{ path: CODE, lines: [1, 1], quote: "DAMAGE = 10" }], tests: [{ path: TESTS, name: LASER_TEST }] })).ok, true);
  assert.deepEqual([(await pairOf(project, address)).state, (await pairOf(project, address)).changed], ["needs-recheck", ["rule", "examples"]]);

  const other = repository({ ".speckeeper/project.toml": 'schema = 1\nid = "other"\n' });
  assert.equal((await copyRequirements(project, { to: other })).ok, true);
  assert.deepEqual(await loadTestPairs(await resolveProject(other)), []);
  assert.equal(readText(dir, TESTS), TEST_CODE);
});
