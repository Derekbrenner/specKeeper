/**
 * README, "Acceptance tests", gate 2 (drift), step by step, against the real
 * CLI and the real `speckeeper serve`. Each test starts where the README says:
 * the specs of gate 1 committed, `sync` run once for the baseline, then
 * fixtures/drift/change.patch applied and committed.
 *
 * Answers come from fixtures/drift/response.json. Only step 6 lets the
 * provider be reached, and there it is a stand-in `claude` that fails.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitAll, folder, git, put, readText } from "../temp.ts";
import { DRIFT_RESPONSE, EVIDENCE, LASER, SPEC, cli, commitPatch, fixtureText, ok, sandbox, serve, synced, until } from "./harness.ts";
import type { Sandbox } from "./harness.ts";

const OBSERVED = fixtureText("drift/expected-observed.md");
const DISPUTED = fixtureText("drift/expected-disputed.md");
const INTENDED = fixtureText("drift/expected-intended.md");
const CODE = "src/combat/weapons.ts";
const PROPOSED = (JSON.parse(fixtureText("drift/response.json")) as { findings: { proposed: { text: string; example: string } }[] }).findings[0]!.proposed;
const LASER_RULE = "A laser hit applies its damage on the tick it is fired.";
const HUNK_LINES = ["-  target.health -= LASER_DAMAGE;", "+  world.pending.push({ tick: world.tick + 1, target, damage: LASER_DAMAGE });"];

const head = (dir: string): string => git(dir, "rev-parse", "HEAD").trim();
const status = async (box: Sandbox, dir: string): Promise<any> => JSON.parse((await ok(box, dir, ["status", "--json"])).out);
const sync = (box: Sandbox, dir: string, ...more: string[]) => ok(box, dir, ["sync", "--yes", ...more], { replay: DRIFT_RESPONSE });

/** The fixture with LASER-01 confirmed and the patch committed and synced: the dispute is open. */
async function disputed(box: Sandbox): Promise<string> {
  const dir = await synced(box, "confirmed");
  commitPatch(dir);
  await sync(box, dir);
  assert.equal(readText(dir, SPEC), DISPUTED);
  return dir;
}

test("gate 2 step 1: with LASER-01 observed, sync gives expected-observed.md and no dispute", async () => {
  const box = sandbox();
  const dir = await synced(box, "observed");
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md"));
  const patched = commitPatch(dir);

  const run = await sync(box, dir);
  assert.equal(readText(dir, SPEC), OBSERVED);
  assert.equal(run.out.includes("Dispute"), false, run.out);
  const model = await status(box, dir);
  assert.deepEqual([model.disputes, model.regressions, model.totals.rules.disputed, model.lastSyncedCommit], [[], [], 0, patched]);
  assert.equal(head(dir), patched, "no commit");
  assert.deepEqual(box.claudeCalls(), [], "zero provider requests");
});

test("gate 2 step 2: with LASER-01 confirmed, sync gives expected-disputed.md, and status shows one dispute with the hunk and the proposed text", async () => {
  const box = sandbox();
  const dir = await synced(box, "confirmed");
  assert.equal(readText(dir, SPEC), fixtureText("document/expected-confirmed.md"));
  commitPatch(dir);

  await sync(box, dir);
  assert.equal(readText(dir, SPEC), DISPUTED);
  const model = await status(box, dir);
  assert.equal(model.disputes.length, 1);
  const [shown] = model.disputes;
  assert.deepEqual([shown.address, shown.text, shown.dispute.path, shown.dispute.proposed.text], [LASER, LASER_RULE, CODE, PROPOSED.text]);
  assert.deepEqual((shown.dispute.hunk as string).split("\n").filter((l) => /^[+-]/.test(l)), HUNK_LINES);

  const printed = (await ok(box, dir, ["status"])).out;
  assert.match(printed, /^Disputes \(1\):\n  combat\.weapons#LASER-01 /);
  for (const line of HUNK_LINES) assert.ok(printed.includes(line), printed);
  assert.ok(printed.includes(PROPOSED.text), printed);
  assert.match(printed, /Provider requests: 0/);
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 2 step 3: resolve --intended gives expected-intended.md; from the disputed state again, resolve --regression changes no rule text and status shows one known regression", async () => {
  const box = sandbox();
  const dir = await disputed(box);
  await ok(box, dir, ["resolve", LASER, "--intended"]);
  assert.equal(readText(dir, SPEC), INTENDED);
  assert.deepEqual((await status(box, dir)).disputes, []);

  const other = await disputed(box);
  await ok(box, other, ["resolve", LASER, "--regression"]);
  assert.equal(readText(other, SPEC), DISPUTED, "no rule text changed");
  const model = await status(box, other);
  assert.deepEqual([model.disputes.length, model.regressions.length, model.regressions[0].address], [0, 1, LASER]);
  assert.match((await ok(box, other, ["status"])).out, /Known regressions \(1\):\n  combat\.weapons#LASER-01 /);
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 2 step 4: the same dispute when the change arrives as a merge, a squash and a fast-forward", async () => {
  const box = sandbox();
  const arrive: Record<string, (dir: string) => void> = {
    commit: (dir) => void commitPatch(dir),
    merge: (dir) => {
      git(dir, "checkout", "-q", "-b", "feature");
      commitPatch(dir);
      git(dir, "checkout", "-q", "main");
      // Main moves too, so the merge is a real one.
      put(dir, { "NOTES.md": "notes\n" });
      commitAll(dir);
      git(dir, "merge", "-q", "--no-ff", "-m", "merge the laser delay", "feature");
    },
    squash: (dir) => {
      git(dir, "checkout", "-q", "-b", "feature");
      const code = readText(dir, CODE);
      writeFileSync(join(dir, CODE), code.replace("target.health -= LASER_DAMAGE;", "target.health -= LASER_DAMAGE * 2;"));
      commitAll(dir);
      writeFileSync(join(dir, CODE), code);
      commitAll(dir);
      commitPatch(dir);
      git(dir, "checkout", "-q", "main");
      git(dir, "merge", "-q", "--squash", "feature");
      git(dir, "commit", "-q", "-m", "delay laser damage (squashed)");
    },
    "fast-forward": (dir) => {
      git(dir, "checkout", "-q", "-b", "feature");
      commitPatch(dir);
      git(dir, "checkout", "-q", "main");
      git(dir, "merge", "-q", "--ff-only", "feature");
    },
  };
  const seen: Record<string, unknown> = {};
  for (const [how, change] of Object.entries(arrive)) {
    const dir = await synced(box, "confirmed");
    change(dir);
    assert.equal(git(dir, "branch", "--show-current").trim(), "main", how);
    await sync(box, dir);
    assert.equal(readText(dir, SPEC), DISPUTED, how);
    const model = await status(box, dir);
    assert.equal(model.disputes.length, 1, how);
    const { commit: _commit, time: _time, ...dispute } = model.disputes[0].dispute;
    seen[how] = { address: model.disputes[0].address, text: model.disputes[0].text, dispute };
  }
  for (const how of ["merge", "squash", "fast-forward"]) assert.deepEqual(seen[how], seen["commit"], how);
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 2 step 5: with serve running and automatic sync on, committing the patch gives an automatic run in activity and the dispute in the inbox, and it is resolved through the workspace", async () => {
  const box = sandbox();
  const dir = await synced(box, "confirmed");
  const baseline = head(dir);
  const web = await serve(box, dir, { replay: DRIFT_RESPONSE });
  try {
    // Turned on as the page does it: with the digest of what the page showed.
    const shown = await web.get("/api/automatic-sync");
    assert.equal(shown.status, 200, JSON.stringify(shown.body));
    assert.equal(shown.body.status.enabled, false, "off until it is turned on");
    const on = await web.post("/api/automatic-sync", { action: "enable", consent: shown.body.disclosure.digest, dailyLimitUsd: 5 });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.status.state, "watching");
    const interval = on.body.status.intervalSeconds as number;
    assert.ok(interval > 0 && interval <= 60, `the polling interval is ${interval} s`);

    // Turning it on looks once straight away. Wait for that look to be over, so that the run below
    // is one the timer started by itself after the commit, not the one turning it on started.
    await until("the first look", async () => (await web.get("/api/automatic-sync")).body.status.lastAttempt, 20_000);
    const patched = commitPatch(dir);
    const started = Date.now();
    const run = await until(
      "an automatic run",
      async () => (await web.get("/api/runs?trigger=automatic")).body.runs.find((r: { outcome: string; commitRange: { to: string } | null }) => r.outcome !== "running" && r.commitRange?.to === patched),
      interval * 2000 + 20_000,
    );
    // Within a polling interval, give or take the run itself.
    assert.ok(Date.now() - started <= interval * 1000 + 15_000, `it took ${Date.now() - started} ms`);
    assert.deepEqual([run.command, run.trigger, run.outcome, run.commitRange, run.counts.disputesRaised], ["sync", "automatic", "succeeded", { from: baseline, to: patched }, 1]);
    assert.equal(readText(dir, SPEC), DISPUTED);

    const inbox = await web.get("/api/inbox");
    assert.deepEqual(inbox.body.items.map((i: { id: string }) => i.id).filter((id: string) => id.startsWith("dispute:")), [`dispute:${LASER}`]);
    const item = inbox.body.items[0];
    assert.deepEqual([item.kind, item.runId, item.rule.dispute.proposed.text], ["dispute", run.id, PROPOSED.text]);
    assert.deepEqual(inbox.body.review, await status(box, dir), "the inbox is what status --json prints");
    // It never commits (UI-09).
    assert.deepEqual([head(dir), git(dir, "diff", "--cached", "--name-only")], [patched, ""]);

    const resolved = await web.post("/api/inbox/resolve", { address: LASER, expectText: LASER_RULE, resolution: { kind: "intended" } });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    assert.equal(readText(dir, SPEC), INTENDED);
    assert.deepEqual((await web.get("/api/inbox")).body.review.disputes, []);
  } finally {
    await web.stop();
  }
  assert.deepEqual(box.claudeCalls(), []);
});

test("gate 2 step 6: a force-push over the synced commit is reported as a gap; with the provider failing the range is marked not analyzed and the checkpoint is unchanged", async () => {
  const box = sandbox();

  // --- The gap. The synced commit is pushed, replaced on the remote by a force-push, and the replacement pulled.
  const dir = await synced(box, "confirmed");
  const remote = join(folder(), "remote.git");
  git(dir, "init", "-q", "--bare", "-b", "main", remote);
  git(dir, "remote", "add", "origin", remote);
  commitPatch(dir);
  git(dir, "push", "-q", "origin", "main");
  await sync(box, dir);
  const syncedCommit = head(dir);
  assert.equal((await status(box, dir)).lastSyncedCommit, syncedCommit);
  git(dir, "checkout", "-q", "--", "specs", ".speckeeper");

  const other = join(folder(), "other");
  git(dir, "clone", "-q", remote, other);
  git(other, "commit", "-q", "--amend", "-m", "delay laser damage, reworded");
  git(other, "push", "-q", "--force", "origin", "main");
  git(dir, "fetch", "-q", "origin");
  git(dir, "reset", "-q", "--hard", "origin/main");
  assert.notEqual(head(dir), syncedCommit);
  assert.throws(() => git(dir, "merge-base", "--is-ancestor", syncedCommit, "HEAD"), "the synced commit is no longer in the history");

  const before = readText(dir, SPEC);
  const gap = await cli(box, dir, ["sync", "--yes"], { replay: DRIFT_RESPONSE });
  assert.notEqual(gap.code, 0, "a gap is not a clean result");
  assert.match(gap.out + gap.err, /gap/i);
  assert.match(gap.out + gap.err, /--from/);
  assert.match(gap.out + gap.err, /--baseline/);
  const reported = JSON.parse((await cli(box, dir, ["sync", "--yes", "--json"], { replay: DRIFT_RESPONSE })).out);
  assert.deepEqual([reported.ok, reported.outcome], [false, "gap"]);
  assert.equal(readText(dir, SPEC), before);
  assert.equal((await status(box, dir)).lastSyncedCommit, syncedCommit, "the checkpoint did not move");
  assert.deepEqual(box.claudeCalls(), [], "nothing was asked so far");

  // --- The provider fails. No recording: the request goes to `claude`, which here is a stand-in that fails.
  const failing = await synced(box, "confirmed");
  const baseline = head(failing);
  commitPatch(failing);
  const spec = readText(failing, SPEC);
  const evidence = readText(failing, EVIDENCE);
  const failed = await cli(box, failing, ["sync", "--yes", "--json"]);
  assert.notEqual(failed.code, 0, failed.out);
  const report = JSON.parse(failed.out);
  assert.deepEqual([report.ok, report.outcome], [false, "not-analyzed"]);
  assert.ok(report.notAnalyzed.length >= 1, JSON.stringify(report.notAnalyzed));
  assert.deepEqual([readText(failing, SPEC), readText(failing, EVIDENCE)], [spec, evidence], "nothing was written");
  assert.equal((await status(box, failing)).lastSyncedCommit, baseline, "the checkpoint is unchanged");
  const printed = await cli(box, failing, ["sync", "--yes"]);
  assert.notEqual(printed.code, 0);
  assert.match(printed.out, /Not analyzed/);
  assert.equal(/nothing new|up to date/i.test(printed.out), false, "never reported as clean");
  // The stand-in was reached, and only it.
  assert.ok(box.claudeCalls().length >= 2);
  const { runs } = JSON.parse((await ok(box, failing, ["runs", "--json"])).out);
  assert.deepEqual([runs[0].command, runs[0].outcome, runs[0].provider], ["sync", "not-analyzed", "claude-code"]);

  // With the provider back, the same range is analyzed and the checkpoint moves.
  await sync(box, failing);
  assert.equal(readText(failing, SPEC), DISPUTED);
  assert.equal((await status(box, failing)).lastSyncedCommit, head(failing));
});
