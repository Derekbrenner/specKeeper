/**
 * What upkeep may spend in a day, and its pause (UPKEEP-09). Costs come from
 * a stand-in executable and the clock is given, so nothing waits and no model
 * is called.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { formatUpkeepStatus } from "../src/cli/upkeep.ts";
import { resolveProject } from "../src/cli/project.ts";
import { listRuns } from "../src/runs/index.ts";
import { DEFAULT_DAILY_LIMIT_USD, UpkeepStore, changeUpkeep, runUpkeep, upkeepStatus, upkeepWanted } from "../src/upkeep/index.ts";
import type { UpkeepOptions, UpkeepReport, UpkeepStatus, UpkeepStep } from "../src/upkeep/index.ts";
import { FakeClaude } from "./fake-claude.ts";
import { put } from "./temp.ts";
import { CODE, assertTidy, audited, cannonChanged, cli, delayLaser, edit, findings, head, laserChanged, place, push, slowCannon, upkeep } from "./upkeep-place.ts";

const NOON = new Date(2026, 2, 4, 12);
const TOMORROW = new Date(2026, 2, 5, 0, 1);
const at = (time: Date) => (): Date => time;

/** Runs upkeep against a stand-in whose every request costs `cost`; null: it does not say. */
async function paid(dir: string, claude: FakeClaude, cost: number | null, answer: object, time: Date, more: UpkeepOptions = {}, step: (step: UpkeepStep) => void = () => {}): Promise<UpkeepReport> {
  claude.answer({ output: answer, result: { total_cost_usd: cost } });
  return runUpkeep(await resolveProject(dir), { env: { ...process.env, ...claude.env }, now: at(time), progress: (e) => step(e.step), ...more });
}
const statusAt = async (dir: string, time: Date): Promise<UpkeepStatus> => upkeepStatus(await resolveProject(dir), { now: at(time) });
const wantedAt = async (dir: string, time: Date): Promise<boolean> => upkeepWanted(await resolveProject(dir), { now: at(time) });
const slower = findings(cannonChanged(5));

test("UPKEEP-09: turning it on shows the daily limit it sets, and a limit that is none is refused", async () => {
  const { dir } = await place(false);
  assert.match((await cli(dir, "--on", "main")).err, /Daily limit: \$5\.00, which --limit <usd> changes/);
  for (const bad of ["0", "-1", "lots", "1e9"]) await assert.rejects(cli(dir, "--on", "main", `--limit=${bad}`, "--yes"), /--limit takes dollars a day/);
  assert.equal((await statusAt(dir, NOON)).enabled, false);
  assert.match((await cli(dir, "--on", "main", "--limit", "2.5", "--yes")).err, /Daily limit: \$2\.50/);
  assert.equal((await statusAt(dir, NOON)).dailyLimitUsd, 2.5);
  // Reading the terms again keeps the limit that was set.
  assert.match((await cli(dir, "--on", "main", "--yes")).out, /already\. Its daily limit is \$2\.50/);
});

test("UPKEEP-09: the limit is reached at noon with two commits left: both stay due with the reason, and the first run the next day covers them", async () => {
  const { dir, bare, mate } = await place();
  const claude = new FakeClaude({});
  push(mate, "slower", slowCannon(5));
  // This one costs all of the day's limit, so its own rechecks and renewals wait too.
  assert.equal((await paid(dir, claude, 5, slower, NOON)).outcome, "pushed");
  const from = await audited(dir);
  push(mate, "laser", delayLaser);
  const to = push(mate, "slower still", (d) => edit(d, CODE, "AUTOCANNON_TRAVEL_TICKS = 5", "AUTOCANNON_TRAVEL_TICKS = 6"));
  const calls = claude.calls.length;
  const stopped = await paid(dir, claude, 0.01, slower, NOON);
  assert.deepEqual([stopped.ok, stopped.outcome, stopped.due.commits, claude.calls.length, await audited(dir), head(bare, "main")], [false, "paused", 2, calls, from, to]);
  assert.match(stopped.reason!, /the daily limit of \$5\.00 for upkeep is reached: \$5\.00 was spent by it today/);
  const status = await statusAt(dir, NOON);
  assert.deepEqual([status.standing, status.due.commits, status.reason, status.spentToday], ["limit", 2, stopped.reason, { usd: 5, unknown: false }]);
  assert.match(formatUpkeepStatus(status), /Due: 2 commits[\s\S]*Stopped by the daily limit\. The first run tomorrow goes on[\s\S]*Spent today: \$5\.00 of \$5\.00/);
  assert.doesNotMatch(formatUpkeepStatus(status), /Nothing due/);
  assert.equal(await wantedAt(dir, NOON), false);

  assert.equal(await wantedAt(dir, TOMORROW), true);
  assert.equal((await statusAt(dir, TOMORROW)).standing, "due");
  const next = await paid(dir, claude, 0.01, findings(laserChanged, cannonChanged(6)), TOMORROW);
  assert.deepEqual([next.outcome, next.range, next.due.commits], ["pushed", { from, to }, 0], next.reason ?? "");
  assertTidy(dir);
});

test("UPKEEP-09: a request that would pass the limit is not sent, and raising the limit lets the next run go on", async () => {
  const { dir, mate } = await place();
  const claude = new FakeClaude({});
  assert.equal((await cli(dir, "--limit", "0.01")).code, 0);
  push(mate, "slower", slowCannon(5));
  const from = await audited(dir);
  const over = await paid(dir, claude, 0.01, slower, NOON);
  assert.deepEqual([over.outcome, over.due.commits, claude.calls.length, await audited(dir)], ["paused", 1, 0, from]);
  assert.match(over.reason!, /estimated at \$0\.\d\d, more than the daily limit of \$0\.01 for upkeep allows on any day; raise it with `speckeeper upkeep --limit <usd>`/);
  assert.equal(await wantedAt(dir, NOON), false);
  assert.equal((await cli(dir, "--limit", "3")).code, 0);
  assert.deepEqual([await wantedAt(dir, NOON), await audited(dir)], [true, from]);
  assert.equal((await paid(dir, claude, 0.01, slower, NOON)).outcome, "pushed");
});

test("UPKEEP-09: a cost nobody said counts as what was estimated for it, and is said to be unknown", async () => {
  const { dir, mate } = await place();
  const claude = new FakeClaude({});
  push(mate, "slower", slowCannon(5));
  const report = await paid(dir, claude, null, slower, NOON);
  const { runs } = await listRuns(await resolveProject(dir), { command: "upkeep" });
  const estimated = runs.filter((r) => (r.usage?.requests ?? 0) > 0).reduce((n, r) => n + r.preview!.estimatedCostUsd!, 0);
  const status = await statusAt(dir, NOON);
  assert.ok(estimated > 0);
  assert.equal(status.spentToday.usd.toFixed(9), estimated.toFixed(9));
  assert.deepEqual([report.spent.unknown, status.spentToday.unknown], [true, true]);
  assert.match(formatUpkeepStatus(status), /Spent today: about \$.*did not say what it cost and counts as its estimate/);
  assert.deepEqual((await statusAt(dir, TOMORROW)).spentToday, { usd: 0, unknown: false });
});

test("UPKEEP-09: a caller's smaller limit decides, and is not taken for the daily one", async () => {
  const { dir, mate } = await place();
  const claude = new FakeClaude({});
  push(mate, "slower", slowCannon(5));
  const report = await paid(dir, claude, 0.01, slower, NOON, { spendLimitUsd: 0.001 });
  assert.deepEqual([report.outcome, claude.calls.length], ["paused", 0]);
  assert.match(report.reason!, /would pass the spend limit of \$0\.00 for this run/);
  const status = await statusAt(dir, NOON);
  assert.deepEqual([status.standing, status.lastAttempt?.pausedBy, await wantedAt(dir, NOON)], ["due", "run-limit", true]);
  // A larger one does not lift the daily limit.
  await cli(dir, "--limit", "0.01");
  assert.match((await paid(dir, claude, 0.01, slower, NOON, { spendLimitUsd: 100 })).reason!, /daily limit of \$0\.01/);
});

test("UPKEEP-09: under a limit a model without a known price is sent nothing, and it says to name another", async () => {
  const { dir, mate } = await place();
  push(mate, "model", (d) => {
    const path = join(d, ".speckeeper/project.toml");
    const text = readFileSync(path, "utf8");
    writeFileSync(path, /^\[model\]/m.test(text) ? text.replace(/^name = .*$/m, 'name = "some-new-model"') : `${text}\n[model]\nname = "some-new-model"\n`);
    slowCannon(5)(d);
  });
  const claude = new FakeClaude({});
  const report = await paid(dir, claude, 0.01, slower, NOON);
  assert.deepEqual([report.outcome, report.due.commits, claude.calls.length], ["paused", 1, 0]);
  assert.match(report.reason!, /under \[model\] in \.speckeeper\/project\.toml, name a model whose price is known/);
});

test("UPKEEP-09: paused, it fetches, sends and pushes nothing and its commits stay due; resumed, it takes them up", async () => {
  const { dir, bare, mate } = await place();
  const from = await audited(dir);
  const to = push(mate, "slower", slowCannon(5));
  const failed = await upkeep(dir);
  assert.deepEqual([failed.outcome, failed.due.commits], ["not-analyzed", 1]);
  assert.match((await cli(dir, "--pause")).out, /commits stay due/);
  push(mate, "readme", (d) => put(d, { "README.md": "game\n" }));
  const steps: UpkeepStep[] = [];
  const paused = await upkeep(dir, { audit: [slower] }, (step) => steps.push(step));
  assert.deepEqual([paused.ok, paused.outcome, paused.due.commits, steps, await audited(dir)], [false, "paused", 1, [], from]);
  const status = await upkeepStatus(await resolveProject(dir));
  assert.deepEqual([status.standing, status.tip, upkeepWanted(await resolveProject(dir))], ["paused", to, false]);
  assert.match((await cli(dir, "--status")).out, /and paused\. `speckeeper upkeep --resume` goes on\.[\s\S]*Due: 1 commit\./);

  assert.equal((await cli(dir, "--resume")).code, 0);
  const report = await upkeep(dir, { audit: [slower] });
  assert.deepEqual([report.outcome, report.range?.from, head(dir)], ["pushed", from, head(bare, "main")]);
});

test("UPKEEP-09: paused before the audit was sent, nothing goes out; paused after it, nothing is pushed and nothing is paid for twice", async () => {
  const { dir, bare, mate } = await place();
  const project = await resolveProject(dir);
  const pauseAt = (wanted: UpkeepStep) => (step: UpkeepStep): void => void (step === wanted && changeUpkeep(project, { paused: true }));
  const claude = new FakeClaude({});
  const to = push(mate, "slower", slowCannon(5));
  const before = await paid(dir, claude, 0.01, slower, NOON, {}, pauseAt("audit"));
  assert.deepEqual([before.outcome, before.due.commits, claude.calls.length], ["paused", 1, 0]);
  assert.match(before.reason!, /paused before this was sent/);

  changeUpkeep(project, { paused: false });
  const after = await paid(dir, claude, 0.01, slower, NOON, {}, pauseAt("renew"));
  assert.deepEqual([after.outcome, after.due.commits, head(bare, "main")], ["paused", 1, to]);
  assert.match(after.reason!, /paused while it ran, so nothing was pushed/);
  assert.notEqual(head(dir), to, "a paused upkeep does not move the local copy either");
  const audits = claude.calls.length;
  const sends = (c: { stdin: string }): boolean => c.stdin.includes("AUTOCANNON_TRAVEL_TICKS = 3");
  assert.equal(claude.calls.some(sends), true);

  changeUpkeep(project, { paused: false });
  const done = await paid(dir, claude, 0.01, slower, NOON);
  assert.deepEqual([done.outcome, done.due.commits, head(bare, "main")], ["pushed", 0, done.commit], done.reason ?? "");
  assert.equal(claude.calls.slice(audits).some(sends), false, "the change is not sent again");
});

test("UPKEEP-09: settings and state of a version without a limit are read: the default limit holds and nothing is forgotten", async () => {
  const { dir, mate } = await place();
  const project = await resolveProject(dir);
  const store = new UpkeepStore(project);
  const rewrite = (name: string, change: (value: Record<string, unknown>) => void): void => {
    const file = join(store.dir, name);
    const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    change(value);
    writeFileSync(file, JSON.stringify(value));
  };
  rewrite("settings.json", (v) => {
    delete v["dailyLimitUsd"];
    delete v["paused"];
  });
  rewrite("state.json", (v) => {
    delete v["rechecked"];
    delete v["rechecksDue"];
  });
  const from = await audited(dir);
  const status = await upkeepStatus(project);
  assert.deepEqual([status.standing, status.dailyLimitUsd, status.audited], ["waiting", DEFAULT_DAILY_LIMIT_USD, from]);
  push(mate, "slower", slowCannon(5));
  const report = await upkeep(dir, { audit: [slower] });
  assert.deepEqual([report.outcome, report.range?.from], ["pushed", from], report.reason ?? "");
});

test("the limit, the pause and going on are refused while upkeep is off", async () => {
  const { dir } = await place(false);
  for (const args of [["--limit", "3"], ["--pause"], ["--resume"]]) await assert.rejects(cli(dir, ...args), /upkeep is off for this project; turn it on first/);
  await assert.rejects(cli(dir, "--pause", "--resume"), /give one of/);
});
