/**
 * Upkeep compares the tests its range affected with their rules (CHECK-06,
 * CHECK-07), under the same budget as the audit before it. Which pairs those
 * are is worked out without a model; the answers here are recorded.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isWaiting, loadTestPairs, pairsAffectedSince, recheckTests } from "../src/checks/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { getRun } from "../src/runs/index.ts";
import { changeUpkeep, runUpkeep } from "../src/upkeep/index.ts";
import { FakeClaude } from "./fake-claude.ts";
import { commitAll, git, put, readText, run } from "./temp.ts";
import { ALL_UNCHANGED, CANNON, EVIDENCE, LASER, SPEC, TESTS, assertTidy, checked, cli, edit, head, holds, place, push, recorded, show, upkeep } from "./upkeep-place.ts";

const HIT = "combat.weapons#HIT-01";
const LASER_ASSERTS = "assert.equal(target.health, 90);";
const CANNON_ASSERTS = "assert.equal(target.health, 96);";
/** Edits the laser's and the autocannon's test in one file, without moving a line. */
const editTests = (dir: string): void => {
  edit(dir, TESTS, LASER_ASSERTS, `${LASER_ASSERTS} // 100 - 10`);
  edit(dir, TESTS, CANNON_ASSERTS, `${CANNON_ASSERTS} // 100 - 4`);
};
const states = async (dir: string): Promise<Record<string, string>> => Object.fromEntries((await loadTestPairs(await resolveProject(dir))).map((p) => [p.address, p.state]));
const NEVER = { [HIT]: "never-checked", [LASER]: "never-checked", [CANNON]: "never-checked" };

test("CHECK-06: a commit that edits one test file cited by several rules rechecks only the two whose test it changed", async () => {
  const { dir, bare, mate } = await place();
  push(mate, "tests", editTests);
  const report = await upkeep(dir, { audit: [ALL_UNCHANGED], recheck: [[checked(18, LASER_ASSERTS, "still-checks", 1), checked(30, CANNON_ASSERTS, "still-checks", 2)]] });
  assert.deepEqual([report.outcome, report.files], ["pushed", [EVIDENCE]], report.reason ?? "");
  assert.deepEqual(report.rechecked.map((r) => [r.address, r.result]).sort(), [[CANNON, "still-checks"], [LASER, "still-checks"]]);
  assert.deepEqual(await states(dir), { ...NEVER, [LASER]: "still-checks", [CANNON]: "still-checks" });
  // Recorded, previewed and unattended like the audit; the third test is not in it.
  const records = await Promise.all(report.runs.map(async (id) => (await getRun(await resolveProject(dir), id))!));
  assert.deepEqual(records.map((r) => [r.command, r.trigger]), records.map(() => ["upkeep", "automatic"]));
  assert.ok(records.some((r) => r.preview!.items.some((i) => i.path === TESTS)));
  // With the record on the branch, no clone compares them again.
  assert.equal((await upkeep(dir)).outcome, "nothing-due");
  git(mate, "pull", "-q", "--rebase");
  assert.deepEqual((await states(mate))[LASER], "still-checks");
  assert.equal(show(bare, "main", SPEC), readText(dir, SPEC));
});

test("CHECK-06: a person can recheck chosen rules at any time, and with --offline nothing is sent and both still need it", async () => {
  const { dir } = await place(false);
  const env = recorded([checked(18, LASER_ASSERTS, "still-checks", 1), checked(30, CANNON_ASSERTS, "still-checks", 2)]);
  const both = await recheckTests(await resolveProject(dir), { targets: [LASER, CANNON], yes: true, env });
  assert.deepEqual(both.results.map((r) => r.result), ["still-checks", "still-checks"]);
  editTests(dir);
  const offline = await run(dir, "recheck", LASER, CANNON, "--offline", "--json");
  assert.match(offline.out, /LASER-01/);
  assert.deepEqual(await states(dir), { ...NEVER, [LASER]: "needs-recheck", [CANNON]: "needs-recheck" });
});

test("CHECK-07: tests that were never compared are sent nowhere when upkeep is turned on or audits other changes, only once their own rule or test changes", async () => {
  const { dir, mate } = await place();
  assert.deepEqual(await states(dir), NEVER);
  push(mate, "a comment", (d) => edit(d, "src/combat/weapons.ts", "world.tick += 1;", "world.tick += 1; // one"));
  const other = await upkeep(dir, { audit: [ALL_UNCHANGED], recheck: [] });
  assert.deepEqual([other.outcome, other.rechecked, await states(dir)], ["verified", [], NEVER]);

  push(mate, "its rule", (d) => {
    edit(d, SPEC, "A shot that misses deals no damage.", "A shot that misses does no damage.");
    edit(d, "src/combat/weapons.ts", "// one", "// one tick");
  });
  const report = await upkeep(dir, { audit: [ALL_UNCHANGED], recheck: [[checked(10, "assert.equal(target.health, 100);")]] });
  assert.deepEqual(report.rechecked.map((r) => [r.address, r.result]), [[HIT, "still-checks"]], JSON.stringify(report.notAnalyzed));
  assert.deepEqual(await states(dir), { ...NEVER, [HIT]: "still-checks" });
});

test("CHECK-06: a finding is pushed with the audit and waits in the inbox, and no rule is changed for it", async () => {
  const { dir, bare, mate } = await place();
  const spec = show(bare, "main", SPEC);
  push(mate, "weaker", (d) => edit(d, TESTS, LASER_ASSERTS, "assert.equal(target.health, 88);"));
  const report = await upkeep(dir, { audit: [ALL_UNCHANGED], recheck: [[checked(18, "assert.equal(target.health, 88);", "no-longer")]] });
  assert.deepEqual([report.outcome, report.rechecked.map((r) => [r.address, r.result]), report.disputes], ["pushed", [[LASER, "no-longer"]], []]);
  assert.equal(show(bare, "main", SPEC), spec);
  // Through the fast-forward it is in the developer's inbox at once.
  assert.equal((await states(dir))[LASER], "no-longer");
  assert.deepEqual((await loadTestPairs(await resolveProject(dir))).filter(isWaiting).map((p) => p.address), [LASER]);
  assert.equal((await upkeep(dir)).outcome, "nothing-due");
});

test("CHECK-06: a recheck the limit stopped is carried over: the audit is pushed, status says why, and the next run compares only those", async () => {
  const { dir, bare, mate } = await place();
  push(mate, "tests, and a name", editTests);
  const claude = new FakeClaude({ output: ALL_UNCHANGED, result: { total_cost_usd: 1 } });
  const first = await runUpkeep(await resolveProject(dir), { env: { ...process.env, ...claude.env }, spendLimitUsd: 1 });
  assert.deepEqual([first.outcome, claude.calls.length, first.due], ["unchanged", 1, { commits: 0, renewal: false, rechecks: true }], first.reason ?? "");
  const said = (await cli(dir, "--status")).out;
  assert.match(said, /Due: tests still to compare with their rules\.\nLeft by the last run: .*spend limit of \$1\.00 for this run/);
  assert.deepEqual(await states(dir), NEVER);

  // A commit in between that changes only words is passed over with it.
  push(mate, "words", (d) => edit(d, SPEC, "Resolve weapon fire", "Turn weapon fire"));
  const next = await upkeep(dir, { recheck: [[checked(18, LASER_ASSERTS, "still-checks", 1), checked(30, CANNON_ASSERTS, "still-checks", 2)]] });
  assert.deepEqual([next.outcome, next.rechecked.length, next.due.rechecks, next.runs.length], ["pushed", 2, false, 1], next.reason ?? "");
  assert.match(git(bare, "log", "-1", "--format=%s", "main"), /^(Recheck tests|Update the spec)/);
  assertTidy(dir);
});

test("CHECK-06: paused before the recheck, its pairs stay due with the commits and are compared after it goes on", async () => {
  const { dir, bare, mate } = await place();
  const project = await resolveProject(dir);
  const to = push(mate, "tests", editTests);
  const paused = await upkeep(dir, { audit: [ALL_UNCHANGED] }, (step) => void (step === "recheck" && changeUpkeep(project, { paused: true })));
  assert.deepEqual([paused.due.rechecks, head(bare, "main"), await states(dir)], [true, to, NEVER]);
  changeUpkeep(project, { paused: false });
  const next = await upkeep(dir, { audit: [ALL_UNCHANGED], recheck: [[checked(18, LASER_ASSERTS, "still-checks", 1), checked(30, CANNON_ASSERTS, "still-checks", 2)]] });
  assert.deepEqual([next.outcome, next.rechecked.length, next.due.rechecks], ["pushed", 2, false]);
});

test("RENEW-07, CHECK-06: rechecks and renewals are counted against one daily limit with the audit", async () => {
  const { dir, bare, mate } = await place();
  push(mate, "tests, and a name", (d) => {
    editTests(d);
    edit(d, "src/combat/weapons.ts", "AUTOCANNON_TRAVEL_TICKS", "CANNON_TICKS");
  });
  assert.equal((await cli(dir, "--limit", "1")).code, 0);
  const claude = new FakeClaude({ output: ALL_UNCHANGED, result: { total_cost_usd: 1 } });
  const day = new Date(2026, 2, 4, 12);
  const report = await runUpkeep(await resolveProject(dir), { env: { ...process.env, ...claude.env }, now: () => day });
  assert.deepEqual([report.due, claude.calls.length], [{ commits: 0, renewal: true, rechecks: true }, 1], report.reason ?? "");
  assert.equal(report.notAnalyzed.filter((n) => /daily limit of \$1\.00/.test(n.reason)).length >= 2, true);
  const next = await upkeep(dir, { recheck: [[checked(18, LASER_ASSERTS, "still-checks", 1), checked(30, CANNON_ASSERTS, "still-checks", 2)]], renew: [[holds(CANNON, 21, "world.tick + CANNON_TICKS")]] }, () => {}, { now: () => new Date(2026, 2, 5, 9) });
  assert.deepEqual([next.outcome, next.renewed, next.rechecked.length, next.due], ["pushed", [CANNON], 2, { commits: 0, renewal: false, rechecks: false }], next.reason ?? "");
  assert.match(show(bare, "main", EVIDENCE), /world\.tick \+ CANNON_TICKS/);
});

test("which pairs a range affected is told from Git: not a moved rule, not an untouched test, and a test that is gone is named", async () => {
  const { dir } = await place(false);
  const from = head(dir);
  put(dir, { "notes.txt": "x\n" });
  commitAll(dir);
  assert.deepEqual(await pairsAffectedSince(await resolveProject(dir), from), { affected: [], gone: [] });
  editTests(dir);
  edit(dir, TESTS, "missed laser deals no damage", "a miss");
  commitAll(dir);
  const { affected, gone } = await pairsAffectedSince(await resolveProject(dir), from);
  assert.deepEqual([affected.map((p) => p.address).sort(), gone.map((p) => p.address)], [[CANNON, LASER], [HIT]]);
});
