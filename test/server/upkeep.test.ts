/**
 * Upkeep in the workspace (UPKEEP-01, UPKEEP-09, UI-09): turning it on from
 * the page, and the server that starts it while it runs. Repositories and
 * remotes are temporary, each server has a registry of its own, answers are
 * recorded or come from a stand-in executable, and the clock is given: a look
 * is a `tick()`, and nothing waits for an interval.
 */
import assert from "node:assert/strict";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { listRuns } from "../../src/runs/index.ts";
import { API, CSRF_HEADER } from "../../src/server/shared/api.ts";
import { ApiErrorSchema, AutomaticSyncResponseSchema, InboxResponseSchema } from "../../src/server/shared/model.ts";
import { UPKEEP_API, UpkeepChangeSchema, UpkeepStatusSchema, UpkeepTermsSchema } from "../../src/server/shared/upkeep.ts";
import type { UpkeepRequest, UpkeepStatus, UpkeepTerms } from "../../src/server/shared/upkeep.ts";
import { FIRST_UPKEEP_MS, MAX_UPKEEP_WAIT_MS, createUpkeep } from "../../src/server/upkeep.ts";
import type { UpkeepController } from "../../src/server/upkeep.ts";
import { UpkeepStore } from "../../src/upkeep/index.ts";
import { FakeClaude } from "../fake-claude.ts";
import { documentRun, putRuns } from "../run-records.ts";
import { git, put, readText } from "../temp.ts";
import { LASER, assertTidy, cannonChanged, delayLaser, edit, findings, head, laserChanged, place, protect, push, show, slowCannon, unprotect } from "../upkeep-place.ts";
import { ORIGIN, testApp } from "./helpers.ts";
import type { TestApp, TestOptions } from "./helpers.ts";

const NOON = new Date(2026, 2, 4, 12);
const MINUTE = 60_000;
const slower = findings(cannonChanged(5));
const SPEC = "specs/combat/weapons.md";

interface Served {
  readonly t: TestApp;
  readonly upkeep: UpkeepController;
  readonly claude: FakeClaude;
  /** Moves the clock. */
  readonly at: (time: Date) => void;
}
function serve(dir: string, options: TestOptions = {}): Served {
  const claude = new FakeClaude({ output: slower });
  let time = NOON;
  const now = (): Date => time;
  const env = { ...process.env, ...claude.env };
  const t = testApp(dir, { env, automatic: { now }, ...options });
  return { t, upkeep: t.app.upkeep, claude, at: (next) => void (time = next) };
}

const status = async (t: TestApp): Promise<UpkeepStatus> => UpkeepStatusSchema.parse((await t.get(UPKEEP_API.upkeep)).body);
const terms = async (t: TestApp): Promise<UpkeepTerms> => {
  const res = await t.get(`${UPKEEP_API.terms}?branch=main&remote=origin`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return UpkeepTermsSchema.parse(res.body);
};
const ask = async (t: TestApp, request: UpkeepRequest): Promise<UpkeepStatus> => {
  const res = await t.post(UPKEEP_API.upkeep, request);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return UpkeepChangeSchema.parse(res.body).status;
};
const refused = async (t: TestApp, request: UpkeepRequest): Promise<string> => {
  const res = await t.post(UPKEEP_API.upkeep, request);
  assert.equal(res.status, 409, JSON.stringify(res.body));
  return ApiErrorSchema.parse(res.body).error.message;
};
const enabling = async (t: TestApp, dailyLimitUsd = 5): Promise<UpkeepRequest> => ({ action: "enable", branch: "main", remote: "origin", dailyLimitUsd, consent: (await terms(t)).digest });
const enable = async (t: TestApp, dailyLimitUsd = 5): Promise<UpkeepStatus> => ask(t, await enabling(t, dailyLimitUsd));
/** Waits for something another process does, not for an interval. */
const until = async (what: () => boolean): Promise<void> => {
  for (let i = 0; !what(); i += 1) {
    assert.ok(i < 1000, "it did not happen");
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("UPKEEP-09: turning it on in the workspace shows what it sends, commits and pushes and sets the daily limit", async () => {
  const { dir, bare } = await place(false);
  const { t } = serve(dir);
  const off = await status(t);
  assert.deepEqual([off.state, off.blocked, off.remotes], ["off", null, [{ name: "origin", branches: ["main"], suggested: "main" }]]);
  const shown = await terms(t);
  assert.match(shown.sends, /changed code that a spec document covers.*Excluded and ignored files are never sent/);
  assert.match(shown.commits, /nothing in it but spec and evidence files/);
  assert.match(shown.runs, /The workspace starts it by itself/);
  assert.match(shown.pushes, /straight to main on origin .*never by force/);
  assert.deepEqual([shown.start, shown.pushesTo, shown.dailyLimitUsd], [head(bare, "main"), bare, 5]);
  assert.equal((await status(t)).state, "off", "reading the terms turns nothing on");

  const on = await enable(t, 2.5);
  assert.deepEqual([on.state, on.branch, on.remote, on.dailyLimitUsd, on.audited, on.due.commits], ["waiting", "main", "origin", 2.5, shown.start, 0]);
  assert.equal(git(dir, "status", "--porcelain"), "");
});

test("UPKEEP-09: turning it on without the terms, or with terms that have changed, is refused and turns nothing on", async () => {
  const { dir, mate } = await place(false);
  const { t } = serve(dir);
  const agreed = await enabling(t);
  assert.equal((await t.post(UPKEEP_API.upkeep, { action: "enable", branch: "main", remote: "origin", dailyLimitUsd: 5 })).status, 400);
  assert.equal((await t.post(UPKEEP_API.upkeep, { ...agreed, dailyLimitUsd: 0 })).status, 400);
  assert.match(await refused(t, { ...agreed, consent: "something else" } as UpkeepRequest), /has changed since this page showed it/);

  const config = readText(dir, ".speckeeper/project.toml");
  assert.match(config, /^exclude = \[/m);
  put(dir, { ".speckeeper/project.toml": config.replace(/^exclude = \[/m, 'exclude = [\n  "private/**",') });
  assert.match(await refused(t, agreed), /read it again/);
  put(dir, { ".speckeeper/project.toml": config });
  // A commit that arrived meanwhile would pass unaudited without anybody having been told.
  push(mate, "slower", slowCannon(5));
  assert.match(await refused(t, agreed), /or a commit has reached main; read it again/);
  assert.equal((await status(t)).state, "off");
  assert.equal((await enable(t)).state, "waiting");
});

test("UPKEEP-01: without a remote it cannot be turned on and says why", async () => {
  const { dir } = await place(false);
  git(dir, "remote", "remove", "origin");
  const { t } = serve(dir);
  const off = await status(t);
  assert.deepEqual([off.state, off.remotes], ["off", []]);
  assert.match(off.blocked!, /this project has no remote; add one with/);
  assert.equal((await t.get(`${UPKEEP_API.terms}?branch=main`)).status, 409);
  assert.match(await refused(t, { action: "enable", branch: "main", remote: "origin", dailyLimitUsd: 5, consent: "x" }), /no remote/);
});

test("UPKEEP-01: while the workspace runs it audits what teammates push; where upkeep is off nothing runs", async () => {
  const { dir, bare, mate } = await place(false);
  const { t, upkeep, claude } = serve(dir);
  push(mate, "early", (d) => put(d, { "README.md": "game\n" }));
  await upkeep.tick();
  assert.deepEqual([claude.calls.length, (await status(t)).state], [0, "off"]);

  await enable(t);
  push(mate, "slower, and later", (d) => {
    slowCannon(5)(d);
    delayLaser(d);
  });
  claude.answer({ output: findings(laserChanged, cannonChanged(5)) });
  await upkeep.tick();
  const now = await status(t);
  assert.deepEqual([now.state, now.audited, now.lastAttempt?.outcome, now.localBehind], ["waiting", head(bare, "main"), "pushed", null], now.reason ?? "");
  assert.match(show(bare, "main", SPEC), /\[LASER-01\] \{disputed\}/);
  // The dispute is in the inbox of the page, and the run in its activity.
  const inbox = InboxResponseSchema.parse((await t.get(API.inbox)).body);
  assert.deepEqual(inbox.review.disputes.map((d) => d.address), [LASER]);
  assert.equal((await t.get(`${API.run}?id=${now.lastAttempt!.runId}`)).status, 200);
  const calls = claude.calls.length;
  await upkeep.tick();
  assert.equal(claude.calls.length, calls);
});

test("UPKEEP-09: a reached limit is shown with the commits due and the reason, nothing is tried again that day, and the next day covers them", async () => {
  const { dir, bare, mate } = await place(false);
  const { t, upkeep, claude, at } = serve(dir);
  await enable(t);
  claude.answer({ output: slower, result: { total_cost_usd: 5 } });
  push(mate, "slower", slowCannon(5));
  await upkeep.tick();
  push(mate, "one", delayLaser);
  const to = push(mate, "two", (d) => edit(d, "src/combat/weapons.ts", "AUTOCANNON_TRAVEL_TICKS = 5", "AUTOCANNON_TRAVEL_TICKS = 6"));
  // The first run told that the day's money is gone, so the timer leaves it alone; a person may still ask.
  await ask(t, { action: "run" });
  await upkeep.idle();
  const held = await status(t);
  assert.deepEqual([held.state, held.due.commits, held.spentTodayUsd, held.nextCheckAt], ["limit", 2, 5, null]);
  assert.match(held.reason!, /daily limit of \$5\.00 for upkeep is reached/);
  const attempt = held.lastAttempt;
  at(new Date(NOON.getTime() + 6 * 60 * MINUTE));
  await upkeep.tick();
  assert.deepEqual([(await status(t)).lastAttempt, head(bare, "main")], [attempt, to]);

  at(new Date(2026, 2, 5, 0, 1));
  claude.answer({ output: findings(laserChanged, cannonChanged(6)) });
  await upkeep.tick();
  const done = await status(t);
  assert.deepEqual([done.state, done.due.commits, done.audited], ["waiting", 0, head(bare, "main")], done.reason ?? "");
});

test("UPKEEP-09: paused it does nothing and says so, resumed it goes on, and changing the limit keeps what was audited", async () => {
  const { dir, bare, mate } = await place(false);
  const { t, upkeep, claude } = serve(dir);
  for (const action of ["pause", "resume", "run"] as const) assert.match(await refused(t, { action }), /upkeep is off for this project; turn it on first/);
  const { audited } = await enable(t);
  assert.equal((await ask(t, { action: "pause" })).state, "paused");
  const to = push(mate, "slower", slowCannon(5));
  await upkeep.tick();
  assert.match(await refused(t, { action: "run" }), /paused; resume it first/);
  const paused = await status(t);
  assert.deepEqual([paused.state, paused.audited, head(bare, "main"), claude.calls.length], ["paused", audited, to, 0]);
  assert.match(paused.reason!, /nothing is fetched, audited or pushed until it is resumed/);
  const limited = await ask(t, { action: "limit", dailyLimitUsd: 3 });
  assert.deepEqual([limited.dailyLimitUsd, limited.audited, limited.state], [3, audited, "paused"]);

  await ask(t, { action: "resume" });
  await upkeep.tick();
  assert.equal((await status(t)).lastAttempt?.outcome, "pushed");
});

test("UPKEEP-09: a run that fails leaves its commits due with the reason, and is tried again at growing distances", async () => {
  const { dir, bare, mate } = await place(false);
  const { t, upkeep, at } = serve(dir);
  await enable(t);
  push(mate, "slower", slowCannon(5));
  protect(bare);
  await upkeep.tick();
  const failed = await status(t);
  assert.deepEqual([failed.state, failed.due.commits, failed.lastAttempt?.outcome], ["due", 1, "refused"]);
  assert.match(failed.reason!, /main is protected/);

  // Ten minutes, twenty, forty, and never more than four hours.
  let time = NOON.getTime();
  let last = failed.lastAttempt!.at;
  for (const minutes of [10, 20, 40, 80, 160, 240, 240]) {
    at(new Date(time + minutes * MINUTE - 1));
    await upkeep.tick();
    assert.equal((await status(t)).lastAttempt!.at, last, `before ${minutes} minutes`);
    time += minutes * MINUTE;
    at(new Date(time));
    await upkeep.tick();
    const next = (await status(t)).lastAttempt!.at;
    assert.equal(next, new Date(time).toISOString(), `after ${minutes} minutes`);
    last = next;
  }
  assert.equal(MAX_UPKEEP_WAIT_MS, 240 * MINUTE);

  // A person who asks does not wait.
  unprotect(bare);
  await ask(t, { action: "run" });
  await upkeep.idle();
  assert.deepEqual([(await status(t)).state, (await status(t)).due.commits], ["waiting", 0]);
});

test("one run per project at a time, and a project where upkeep is at work is not removed", async () => {
  const { dir, mate } = await place(false);
  const { t, upkeep, claude } = serve(dir);
  await enable(t);
  push(mate, "slower", slowCannon(5));
  const looks = [upkeep.tick(), upkeep.tick()];
  await until(() => claude.calls.length > 0);
  const running = await status(t);
  assert.equal(running.state, "running");
  assert.equal((await ask(t, { action: "run" })).state, "running");
  await Promise.all([...looks, upkeep.idle()]);
  assert.equal((await listRuns({ projectRoot: dir, specRoot: "specs" }, { command: "upkeep" })).runs.length, 1);

  claude.answer({ hang: true });
  push(mate, "slower still", (d) => edit(d, "src/combat/weapons.ts", "AUTOCANNON_TRAVEL_TICKS = 5", "AUTOCANNON_TRAVEL_TICKS = 6"));
  const calls = claude.calls.length;
  const look = upkeep.tick();
  await until(() => claude.calls.length > calls);
  const removal = await t.post(API.removeProject, { id: t.id });
  assert.deepEqual([removal.status, /upkeep is at work/.test(ApiErrorSchema.parse(removal.body).error.message)], [409, true]);
  const pausing = await ask(t, { action: "pause" });
  assert.deepEqual([pausing.state, pausing.pausing, (await ask(t, { action: "resume" })).pausing], ["running", true, false]);
  // Turned off, the run under way ends first and leaves nothing behind.
  assert.equal((await ask(t, { action: "disable" })).state, "off");
  await look;
  assertTidy(dir);
  assert.equal(git(dir, "for-each-ref", "refs/speckeeper"), "");
  assert.equal((await t.post(API.removeProject, { id: t.id })).status, 200);
});

test("UPKEEP-09: a server that stops during a run sends and pushes nothing more, tidies up and leaves the commits due", async () => {
  const { dir, bare, mate } = await place(false);
  const { t, upkeep, claude } = serve(dir);
  await enable(t);
  const to = push(mate, "slower", slowCannon(5));
  claude.answer({ hang: true });
  const look = upkeep.tick();
  await until(() => claude.calls.length > 0);
  const { pid } = claude.calls[0]!;
  await t.app.close();
  await look;
  assert.throws(() => process.kill(pid, 0), "the request under way was stopped");
  assert.equal(head(bare, "main"), to);
  assertTidy(dir);
  await upkeep.tick();
  assert.equal(claude.calls.length, 1, "a closed server starts nothing");

  // The next server takes them up.
  const next = serve(dir, { registryDir: dirname(t.registry.file) });
  assert.deepEqual([(await status(next.t)).state, (await status(next.t)).due.commits], ["due", 1]);
  await next.upkeep.tick();
  assert.deepEqual([(await status(next.t)).state, (await status(next.t)).due.commits], ["waiting", 0]);
});

test("with a timer it looks shortly after the start and then at every interval, and never after it was closed", async (context) => {
  const { dir, mate } = await place(false);
  const first = serve(dir);
  await enable(first.t);
  push(mate, "slower", slowCannon(5));
  context.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const timed = createUpkeep(first.t.host, { intervalMs: 5 * MINUTE, now: () => NOON, env: { ...process.env, ...first.claude.env } });
  const opened = await first.t.host.open(first.t.id);
  assert.deepEqual([(await timed.status(opened)).nextCheckAt, (await timed.status(opened)).intervalSeconds], [new Date(NOON.getTime() + FIRST_UPKEEP_MS).toISOString(), 300]);
  context.mock.timers.tick(FIRST_UPKEEP_MS);
  context.mock.timers.reset();
  await until(() => first.claude.calls.length > 0);
  await timed.idle();
  assert.equal((await timed.status(opened)).nextCheckAt, new Date(NOON.getTime() + 5 * MINUTE).toISOString());
  timed.close();
  assert.equal((await timed.status(opened)).nextCheckAt, null);
});

test("UI-09: upkeep and automatic sync count what they spent apart, each against its own limit", async () => {
  const { dir } = await place(false);
  const { t } = serve(dir);
  await enable(t);
  const usage = { requests: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costBasis: "billed" as const };
  const record = (n: number, command: string, cost: number): void => {
    const iso = new Date(NOON.getTime() - n * 1000).toISOString();
    putRuns(dir, documentRun({ id: `${iso.replace(/[-:.]/g, "")}-00000${n}`, startedAt: iso, endedAt: iso, command, trigger: "automatic", usage: { ...usage, costUsd: cost, costAtLeastUsd: cost } }));
  };
  record(1, "upkeep", 4);
  record(2, "sync", 0.25);
  assert.equal((await status(t)).spentTodayUsd, 4);
  assert.equal(AutomaticSyncResponseSchema.parse((await t.get(API.automaticSync)).body).status.spentTodayUsd, 0.25);
});

test("a server acts only on settings beside its own registry, and gets past settings that cannot be read", async () => {
  const { dir, mate } = await place(false);
  const mine = serve(dir);
  const other = serve(dir);
  await enable(mine.t);
  push(mate, "slower", slowCannon(5));
  await other.upkeep.tick();
  assert.deepEqual([(await status(other.t)).state, other.claude.calls.length], ["off", 0]);

  const store = new UpkeepStore({ projectRoot: dir, specRoot: "specs" }, { SPECKEEPER_HOME: dirname(mine.t.registry.file) });
  writeFileSync(join(store.dir, "settings.json"), "{");
  await mine.upkeep.tick();
  const broken = await status(mine.t);
  assert.deepEqual([broken.state, mine.claude.calls.length], ["unreadable", 0]);
  assert.match(broken.reason!, /turn upkeep off and on again/);
  assert.equal((await ask(mine.t, { action: "disable" })).state, "off");
  assert.equal(existsSync(store.dir), false);
});

test("UPKEEP-10: a local copy that was left behind is shown with what to run, and a remote that is away is a reason", async () => {
  const { dir, bare, mate } = await place(false);
  const { t, upkeep } = serve(dir);
  await enable(t);
  put(dir, { "mine.txt": "mine\n" });
  git(dir, "add", "mine.txt");
  git(dir, "commit", "-q", "-m", "mine");
  push(mate, "slower", slowCannon(5));
  await upkeep.tick();
  const behind = await status(t);
  assert.deepEqual([behind.state, behind.localBehind?.suggest], ["waiting", "git pull --rebase"]);
  renameSync(bare, `${bare}.away`);
  await upkeep.tick();
  const away = await status(t);
  assert.deepEqual([away.state, away.lastAttempt?.outcome], ["due", "failed"]);
  assert.notEqual(away.reason, null);
});

test("PRV-05: changing upkeep needs the page's origin, its token and its session", async () => {
  const { dir } = await place(false);
  const { t } = serve(dir);
  const agreed = await enabling(t);
  for (const body of [agreed, { action: "disable" }, { action: "pause" }, { action: "resume" }, { action: "limit", dailyLimitUsd: 1 }, { action: "run" }]) {
    for (const [headers, code] of [[{ origin: "http://evil.example" }, 403], [{ origin: undefined }, 403], [{ [CSRF_HEADER]: undefined }, 403], [{ cookie: undefined }, 401], [{ host: "evil.example:4747", origin: ORIGIN }, 403]] as const) {
      assert.equal((await t.post(UPKEEP_API.upkeep, body, headers)).status, code, JSON.stringify([body, headers]));
    }
  }
  assert.equal((await t.post(UPKEEP_API.upkeep, { action: "nonsense" })).status, 400);
  assert.equal((await status(t)).state, "off");
  for (const route of [UPKEEP_API.upkeep, `${UPKEEP_API.terms}?branch=main`]) assert.equal((await t.app.inject({ method: "GET", url: t.url(route), headers: { host: t.page["host"]! } })).statusCode, 401);
});
