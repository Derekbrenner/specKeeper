/**
 * Gate 2 in the workspace (UI-03, UI-04, UI-08, UI-09): starting `sync` with
 * its preview approved in the page, resolving disputes in the inbox, and
 * automatic sync, in temporary Git repositories built from fixtures/repo.
 * Answers are replayed or come from a stand-in executable; no model is called.
 * Automatic sync has no timer here: each look at HEAD is a `tick()`.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { resolveProject } from "../../src/cli/project.ts";
import { REPLAY_VARIABLE } from "../../src/model/index.ts";
import { SYNC_STATE_PATH } from "../../src/review/index.ts";
import { buildApp } from "../../src/server/app.ts";
import { AUTOMATIC_FILE } from "../../src/server/automatic.ts";
import { ProjectHost } from "../../src/server/projects.ts";
import { REGISTRY_ENV, openRegistry } from "../../src/server/registry.ts";
import { createSecurity } from "../../src/server/security.ts";
import { API, CSRF_HEADER } from "../../src/server/shared/api.ts";
import {
  ApiErrorSchema,
  ApproveRunResponseSchema,
  AutomaticSyncChangeSchema,
  AutomaticSyncResponseSchema,
  InboxResponseSchema,
  ResolveResponseSchema,
  RunListResponseSchema,
  RunResponseSchema,
  ServerEventSchema,
  SessionSchema,
  StartRunResponseSchema,
  SyncStatusSchema,
} from "../../src/server/shared/model.ts";
import type { AutomaticSync, InboxResponse, ResolveResponse, RunListResponse, RunResponse, ServerEvent, StartRunResponse, SyncStatus } from "../../src/server/shared/model.ts";
import { changeUpkeep, describeUpkeep, turnOffUpkeep, turnOnUpkeep } from "../../src/upkeep/index.ts";
import { acquireLock } from "../../src/write/index.ts";
import { FakeClaude } from "../fake-claude.ts";
import { PROJECT_ROOT } from "../helpers.ts";
import { documentRun, putRuns } from "../run-records.ts";
import { commitAll, folder, git, put, readText, run } from "../temp.ts";
import { registryDir, testApp } from "./helpers.ts";
import type { TestApp, TestOptions } from "./helpers.ts";

// Nothing here may reach a person's own registry, whatever it calls.
process.env[REGISTRY_ENV] = registryDir();

const fixture = (path: string): string => join(PROJECT_ROOT, "fixtures", path);
const text = (path: string): string => readFileSync(fixture(path), "utf8");
const DOCUMENT_RESPONSE = fixture("document/response.json");
const DRIFT_RESPONSE = fixture("drift/response.json");
const DRIFT = { [REPLAY_VARIABLE]: DRIFT_RESPONSE };
const PATCH = fixture("drift/change.patch");
const SPEC = "specs/combat/weapons.md";
const CONFIG = ".speckeeper/project.toml";
const LASER = "combat.weapons#LASER-01";
const LASER_RULE = "A laser hit applies its damage on the tick it is fired.";
const PROPOSED = (JSON.parse(text("drift/response.json")) as { findings: { proposed: { text: string; example: string } }[] }).findings[0]!.proposed;

const head = (dir: string): string => git(dir, "rev-parse", "HEAD").trim();
const checkpoint = (dir: string): string | null => {
  if (!existsSync(join(dir, SYNC_STATE_PATH))) return null;
  return (JSON.parse(readText(dir, SYNC_STATE_PATH)) as { branches: Record<string, { commit: string }> }).branches["main"]?.commit ?? null;
};

/** Runs the CLI with answers replayed from `file`. */
async function replay(file: string, dir: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const before = process.env[REPLAY_VARIABLE];
  process.env[REPLAY_VARIABLE] = file;
  try {
    return await run(dir, ...argv);
  } finally {
    if (before === undefined) delete process.env[REPLAY_VARIABLE];
    else process.env[REPLAY_VARIABLE] = before;
  }
}

/**
 * Gate 2's starting point: fixtures/repo on `main`, documented as in gate 1,
 * LASER-01 confirmed or not, the specs committed, and unless `baseline` is
 * false `sync` run once for the baseline.
 */
async function synced(label: "observed" | "confirmed" = "confirmed", options: { baseline?: boolean; files?: Record<string, string> } = {}): Promise<string> {
  const dir = realpathSync(folder());
  cpSync(fixture("repo"), dir, { recursive: true });
  put(dir, options.files ?? {});
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir);
  assert.equal((await run(dir, "init")).code, 0);
  const documented = await replay(DOCUMENT_RESPONSE, dir, "document", "src/combat", "--yes");
  assert.equal(documented.code, 0, documented.err + documented.out);
  if (label === "confirmed") assert.equal((await run(dir, "confirm", LASER)).code, 0);
  commitAll(dir);
  if (options.baseline !== false) assert.equal((await run(dir, "sync")).code, 0);
  return dir;
}

/** Applies fixtures/drift/change.patch and commits it. */
function commitPatch(dir: string): string {
  git(dir, "apply", PATCH);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "delay laser damage by one tick");
  return head(dir);
}

const app = (dir: string, options: TestOptions = { env: DRIFT }): TestApp => testApp(dir, options);
const runs = async (t: TestApp, query = ""): Promise<RunListResponse> => RunListResponseSchema.parse((await t.get(`${API.runs}${query}`)).body);
const runOf = async (t: TestApp, id: string): Promise<RunResponse> => RunResponseSchema.parse((await t.get(`${API.run}?id=${id}`)).body);
const inbox = async (t: TestApp): Promise<InboxResponse> => InboxResponseSchema.parse((await t.get(API.inbox)).body);
const status = async (t: TestApp): Promise<SyncStatus> => {
  const { status: code, body } = await t.get(API.syncStatus);
  assert.equal(code, 200, JSON.stringify(body));
  return SyncStatusSchema.parse(body);
};
const message = (body: unknown): string => ApiErrorSchema.parse(body).error.message;
const ended = async (t: TestApp, id: string): Promise<RunResponse> => {
  for (let i = 0; i < 400; i += 1) {
    const now = await runOf(t, id);
    if (now.run.outcome !== "running") return now;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the run did not end");
};
const startSync = async (t: TestApp, body: Record<string, unknown> = {}): Promise<StartRunResponse> => {
  const res = await t.post(API.startRun, { command: "sync", ...body });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return StartRunResponseSchema.parse(res.body);
};
/** Starts sync, approves what it would send, and waits for the run to end. */
const syncNow = async (t: TestApp, body: Record<string, unknown> = {}): Promise<RunResponse> => {
  const started = await startSync(t, body);
  assert.ok(started.run !== null, started.nothing ?? "");
  if (started.run.outcome === "running") await t.post(API.approveRun, { id: started.run.id, approve: true });
  return ended(t, started.run.id);
};
const resolve = async (t: TestApp, resolution: Record<string, unknown>, more: Record<string, unknown> = {}): Promise<ResolveResponse> => {
  const res = await t.post(API.resolve, { address: LASER, expectText: LASER_RULE, resolution, ...more });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return ResolveResponseSchema.parse(res.body);
};
/** The fixture with LASER-01 confirmed, the patch committed and synced through the API: the dispute is open. */
async function disputed(options: TestOptions = { env: DRIFT }): Promise<{ t: TestApp; dir: string; run: RunResponse }> {
  const dir = await synced("confirmed");
  commitPatch(dir);
  const t = app(dir, options);
  const done = await syncNow(t);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
  return { t, dir, run: done };
}

const automatic = async (t: TestApp): Promise<AutomaticSync> => AutomaticSyncResponseSchema.parse((await t.get(API.automaticSync)).body).status;
/** Turns automatic sync on as a person does: with the digest of the disclosure that was shown. */
async function enable(t: TestApp, more: Record<string, unknown> = {}): Promise<AutomaticSync> {
  const { disclosure } = AutomaticSyncResponseSchema.parse((await t.get(API.automaticSync)).body);
  const res = await t.post(API.automaticSync, { action: "enable", consent: disclosure.digest, dailyLimitUsd: 5, ...more });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return AutomaticSyncChangeSchema.parse(res.body).status;
}
const automaticRuns = async (t: TestApp): Promise<RunListResponse["runs"]> => (await runs(t, "?trigger=automatic")).runs;

// --- Starting sync (UI-08) ----------------------------------------------------------

test("UI-08, PRV-02: a sync started here shows the hunks and files it would send and sends nothing until approved; with LASER-01 observed it gives expected-observed.md", async () => {
  const fake = new FakeClaude({ output: JSON.parse(text("drift/response.json")) });
  const dir = await synced("observed");
  const baseline = head(dir);
  const patched = commitPatch(dir);
  const t = app(dir, { env: fake.env });
  assert.deepEqual([(await status(t)).state, (await status(t)).ahead, (await status(t)).lastSyncedCommit], ["ahead", 1, baseline]);

  const started = await startSync(t);
  assert.ok(started.run !== null);
  assert.deepEqual([started.run.command, started.run.args, started.run.outcome, started.run.trigger, started.run.commitRange], ["sync", [], "running", "manual", { from: baseline, to: patched }]);
  assert.equal(started.preview!.approval, "pending");
  assert.deepEqual(started.preview!.items.map((i) => [i.path, i.kind, i.redactions]), [
    ["src/combat/weapons.test.ts", "hunk", 0],
    ["src/combat/weapons.ts", "hunk", 0],
    ["src/combat/weapons.test.ts", "file", 0],
    ["src/combat/weapons.ts", "file", 0],
    ["rules of combat.weapons", "hunk", 0],
    ["commit messages", "hunk", 0],
  ]);
  assert.ok(started.preview!.estimatedTokens! > 0 && started.preview!.estimatedCostUsd! > 0);

  // It waits for as long as a person needs: nothing is sent, nothing written, and the checkpoint stays.
  await new Promise((r) => setTimeout(r, 150));
  const waiting = await runOf(t, started.run.id);
  assert.deepEqual([waiting.run.outcome, waiting.run.preview!.approval, waiting.run.usage, waiting.awaitsApprovalHere], ["running", "pending", null, true]);
  assert.deepEqual([fake.calls.length, fake.authChecks], [0, 0], "the model's program was not even started");
  assert.equal(readText(dir, SPEC), text("document/expected.md"));
  assert.equal(checkpoint(dir), baseline);

  const approved = ApproveRunResponseSchema.parse((await t.post(API.approveRun, { id: started.run.id, approve: true })).body);
  assert.equal(approved.run.preview!.approval, "approved");
  const done = await ended(t, started.run.id);
  assert.deepEqual([done.run.outcome, done.run.errors, done.sync], ["succeeded", [], { kind: "range", uncommitted: [], wouldWrite: null }]);
  assert.equal(fake.calls.length, 1);
  assert.equal(readText(dir, SPEC), text("drift/expected-observed.md"), "byte for byte the expected spec");
  // An observed rule is rewritten without a word to anyone (REV-03): no dispute, nothing new in the inbox.
  assert.deepEqual([done.run.counts.rulesRewritten, done.run.counts.disputesRaised], [1, 0]);
  assert.deepEqual((await inbox(t)).review.disputes, []);
  // Nothing was committed or staged, and the checkpoint moved to HEAD.
  assert.deepEqual([head(dir), git(dir, "diff", "--cached", "--name-only"), checkpoint(dir)], [patched, "", patched]);
  const after = await status(t);
  assert.deepEqual([after.state, after.ahead, after.held, after.lastRun!.id, after.uncommittedSpecs.includes(SPEC)], ["up-to-date", 0, false, started.run.id, true]);
});

test("UI-08: declining sends nothing; a dry run writes nothing and leaves the checkpoint; a wrong request starts no run", async () => {
  const dir = await synced("confirmed");
  const baseline = head(dir);
  commitPatch(dir);
  const t = app(dir);

  const declined = await startSync(t);
  await t.post(API.approveRun, { id: declined.run!.id, approve: false });
  const over = await ended(t, declined.run!.id);
  assert.deepEqual([over.run.outcome, over.run.usage, over.run.preview!.approval], ["declined", null, "declined"]);
  assert.deepEqual([readText(dir, SPEC), checkpoint(dir)], [text("document/expected-confirmed.md"), baseline]);
  // Declined is not clean: the range is still to be synced, and the status says the last look did not finish.
  assert.deepEqual([(await status(t)).state, (await status(t)).held], ["ahead", true]);

  const dry = await syncNow(t, { dryRun: true });
  assert.deepEqual([dry.run.args, dry.run.outcome, dry.run.outcomeReason], [["--dry-run"], "succeeded", "dry run: nothing was written"]);
  // No record keeps what a dry run would have written; the server that ran it shows it.
  assert.equal(dry.run.diff, "");
  assert.ok(dry.sync!.wouldWrite!.includes("+- [LASER-01] {disputed} A laser hit applies its damage on the tick it is fired."));
  assert.deepEqual([readText(dir, SPEC), checkpoint(dir)], [text("document/expected-confirmed.md"), baseline]);

  const count = (await runs(t)).runs.length;
  for (const bad of [{ from: "HEAD~1", baseline: true }, { from: "--upload-pack=x" }, { from: "" }, { model: "--dangerously-skip" }, { from: "no-such-commit" }, { dryRun: "yes" }]) {
    const res = await t.post(API.startRun, { command: "sync", ...bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  assert.match(message((await t.post(API.startRun, { command: "sync", from: "no-such-commit" })).body), /does not name a commit/);
  assert.equal((await runs(t)).runs.length, count);
});

test("GIT-01, GIT-07: the first sync records a baseline and analyzes nothing; an up-to-date one records no run; `from` backfills", async () => {
  const dir = await synced("confirmed", { baseline: false });
  const t = app(dir);
  assert.deepEqual([(await status(t)).state, (await status(t)).lastSyncedCommit, (await status(t)).ahead], ["never", null, null]);

  const first = await startSync(t);
  assert.ok(first.run !== null);
  assert.deepEqual([first.run.outcome, first.preview, first.run.usage, first.run.commitRange], ["succeeded", null, null, { from: null, to: head(dir) }]);
  assert.match(first.run.outcomeReason!, /as the baseline of branch main; nothing was analyzed/);
  assert.equal((await runOf(t, first.run.id)).sync!.kind, "baseline");
  assert.equal(checkpoint(dir), head(dir));

  const again = await startSync(t);
  assert.deepEqual([again.run, again.preview], [null, null]);
  assert.match(again.nothing!, /is the last synced commit of branch main; there is nothing new/);
  assert.equal((await runs(t, "?command=sync")).runs.length, 1, "nothing to do records no run");
  assert.equal((await status(t)).state, "up-to-date");

  // A folder without Git cannot be synced, and says so before any run exists.
  const bare = app(realpathSync(folder({ "specs/x.md": "# x\n" })));
  const refused = await bare.post(API.startRun, { command: "sync" });
  assert.equal(refused.status, 409);
  assert.match(message(refused.body), /not in a Git repository/);
  assert.deepEqual([(await status(bare)).state, (await status(bare)).git], ["no-git", false]);
});

// --- Disputes and their resolution (UI-03, UI-04, GIT-06) ------------------------------

test("gate 2 step 2: with LASER-01 confirmed, sync gives expected-disputed.md and the inbox lists the dispute with its hunk and the proposed text", async () => {
  const { t, dir, run: done } = await disputed();
  assert.deepEqual([done.run.outcome, done.run.counts.disputesRaised, done.inboxItems], ["succeeded", 1, 1]);
  const body = await inbox(t);
  const item = body.items[0]!;
  assert.deepEqual([item.id, item.kind, item.runId, item.text], [`dispute:${LASER}`, "dispute", done.run.id, LASER_RULE]);
  assert.deepEqual(item.actions, { confirm: false, edit: false, reject: false, resolve: true });
  assert.equal(item.blocked, null);
  const dispute = item.rule!.dispute!;
  assert.deepEqual([dispute.status, dispute.kind, dispute.commit, dispute.path, dispute.runId], ["open", "changed", head(dir), "src/combat/weapons.ts", done.run.id]);
  assert.ok(dispute.hunk!.includes("-  target.health -= LASER_DAMAGE;") && dispute.hunk!.includes("+  world.pending.push({ tick: world.tick + 1, target, damage: LASER_DAMAGE });"));
  assert.deepEqual(dispute.proposed, { address: "combat.weapons#LASER-02", text: PROPOSED.text, example: PROPOSED.example });
  // The cited lines of the change are read from its commit.
  assert.deepEqual(body.review.disputes[0]!.dispute!.sources.map((s) => [s.path, s.lines]), [["src/combat/weapons.ts", [14, 17]]]);
  const now = await status(t);
  assert.deepEqual([now.state, now.disputes, now.regressions], ["up-to-date", 1, 0]);
});

test("gate 2 step 3, UI-04: resolving as intended gives expected-intended.md byte for byte, and the dispute leaves the inbox", async () => {
  const { t, dir } = await disputed();
  const report = await resolve(t, { kind: "intended" });
  assert.deepEqual([report.ok, report.resolved, report.resolution, report.message, report.retired], [true, true, "intended", null, false]);
  assert.deepEqual(report.replacement, { address: "combat.weapons#LASER-02", text: PROPOSED.text, example: PROPOSED.example });
  assert.deepEqual(report.filesWritten.sort(), [".speckeeper/evidence/combat.weapons.json", SPEC]);
  assert.equal(readText(dir, SPEC), text("drift/expected-intended.md"));
  const after = await inbox(t);
  assert.deepEqual([after.review.disputes, after.review.regressions], [[], []]);
  assert.ok(!after.items.some((i) => i.kind === "dispute"));
  // It is recorded as a run of `resolve`, by a person, with no model (PRV-02).
  const [recorded] = (await runs(t, "?command=resolve")).runs;
  assert.deepEqual([recorded!.args, recorded!.usage, recorded!.model, recorded!.counts.rulesSuperseded], [[LASER, "--intended"], null, null, 1]);
  assert.equal(head(dir), git(dir, "rev-parse", "HEAD").trim());
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");
});

test("UI-04: the proposed text can be reworded before it is accepted, and the replacement is then the person's", async () => {
  const { t, dir } = await disputed();
  const report = await resolve(t, { kind: "intended", text: "Laser damage lands on the tick after the shot.", example: "Given a shot on tick 42, health drops on tick 43." });
  assert.deepEqual(report.replacement, { address: "combat.weapons#LASER-02", text: "Laser damage lands on the tick after the shot.", example: "Given a shot on tick 42, health drops on tick 43." });
  const spec = readText(dir, SPEC);
  assert.ok(spec.includes("- [LASER-02] Laser damage lands on the tick after the shot.\n"));
  assert.ok(spec.includes("- [LASER-01] {superseded LASER-02} A laser hit applies its damage on the tick it is fired.\n"));
  assert.equal(JSON.parse(readText(dir, ".speckeeper/evidence/combat.weapons.json")).rules["LASER-02"].origin, "hand");
  // Text of several lines is not a rule.
  const other = await disputed();
  assert.equal((await other.t.post(API.resolve, { address: LASER, expectText: LASER_RULE, resolution: { kind: "intended", text: "one\ntwo" } })).status, 400);
  assert.equal(readText(other.dir, SPEC), text("drift/expected-disputed.md"));
});

test("gate 2 step 3: resolving as a regression leaves the text and lists a known regression, which can still be settled the other ways", async () => {
  const { t, dir } = await disputed();
  const report = await resolve(t, { kind: "regression" });
  assert.deepEqual([report.ok, report.resolved, report.replacement, report.filesWritten], [true, true, null, [".speckeeper/evidence/combat.weapons.json"]]);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"), "no rule text changed");
  const body = await inbox(t);
  assert.deepEqual([body.review.disputes.length, body.review.regressions.map((r) => r.address)], [0, [LASER]]);
  const item = body.items[0]!;
  assert.deepEqual([item.id, item.rule!.dispute!.status, item.actions.resolve], [`regression:${LASER}`, "regression", true]);
  assert.deepEqual([(await status(t)).disputes, (await status(t)).regressions], [0, 1]);
  // Twice is refused, on the item, with nothing written.
  const twice = await resolve(t, { kind: "regression" });
  assert.deepEqual([twice.ok, twice.resolved, twice.filesWritten], [false, false, []]);
  assert.match(twice.message!, /known regression already/);
  // The person changes their mind: the change was intended after all.
  assert.equal((await resolve(t, { kind: "intended" })).resolved, true);
  assert.equal(readText(dir, SPEC), text("drift/expected-intended.md"));
});

test("GIT-06: a dismissal takes the marker off with its reason, and a new sync of the same change raises nothing", async () => {
  const dir = await synced("confirmed");
  const baseline = head(dir);
  commitPatch(dir);
  // Two looks at the same change: the answer is recorded twice.
  const t = app(dir, { env: { [REPLAY_VARIABLE]: join(folder({ "a.json": JSON.stringify([JSON.parse(text("drift/response.json"))]) }), "a.json") } });
  await syncNow(t);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));

  assert.equal((await t.post(API.resolve, { address: LASER, expectText: LASER_RULE, resolution: { kind: "dismiss", reason: "" } })).status, 400, "a dismissal says why");
  const report = await resolve(t, { kind: "dismiss", reason: "the test harness applies pending damage in the same tick" });
  assert.deepEqual([report.ok, report.resolved, report.resolution], [true, true, "dismiss"]);
  assert.equal(readText(dir, SPEC), text("document/expected-confirmed.md"), "the rule is confirmed again, as it read");
  const kept = JSON.parse(readText(dir, ".speckeeper/evidence/combat.weapons.json")).rules["LASER-01"].dismissed as { reason: string }[];
  assert.deepEqual(kept.map((d) => d.reason), ["the test harness applies pending damage in the same tick"]);
  assert.deepEqual((await inbox(t)).review.disputes, []);

  // The same range once more, the same finding: suppressed, not raised.
  commitAll(dir);
  const again = await syncNow(t, { from: baseline });
  assert.deepEqual([again.run.outcome, again.run.counts.disputesRaised, again.inboxItems], ["succeeded", 0, 0]);
  assert.deepEqual((await inbox(t)).review.disputes, []);
  assert.ok(!readText(dir, SPEC).includes("{disputed}"));
});

test("a resolution is refused when the rule was reworded since the person saw it, or is not disputed, and nothing is written", async () => {
  const { t, dir } = await disputed();
  const before = readText(dir, SPEC);
  for (const resolution of [{ kind: "intended" }, { kind: "regression" }, { kind: "dismiss", reason: "noise" }]) {
    const stale = await resolve(t, resolution, { expectText: "A laser hit applies its damage at once." });
    assert.deepEqual([stale.ok, stale.resolved, stale.filesWritten], [false, false, []], JSON.stringify(resolution));
    assert.match(stale.message!, /reworded|changed since/, JSON.stringify(resolution));
  }
  assert.equal(readText(dir, SPEC), before);
  const other = await t.post(API.resolve, { address: "combat.weapons#HIT-01", expectText: "x", resolution: { kind: "intended" } });
  assert.match(ResolveResponseSchema.parse(other.body).message!, /not disputed; there is nothing to resolve/);
  const missing = await t.post(API.resolve, { address: "combat.weapons#NOPE-01", expectText: "x", resolution: { kind: "regression" } });
  assert.match(ResolveResponseSchema.parse(missing.body).message!, /no rule \[NOPE-01\]/);
  assert.equal(readText(dir, SPEC), before);
  // Where a refusal was found only while writing, the run that found it wrote nothing.
  assert.deepEqual((await runs(t, "?command=resolve")).runs.map((r) => [r.counts.filesWritten, r.outcome === "succeeded"]).filter(([n, ok]) => n !== 0 || ok), []);
  // While another command writes, a decision is refused and says who holds the lock.
  const lock = acquireLock({ projectRoot: dir, specRoot: "specs" }, "sync");
  try {
    const held = await t.post(API.resolve, { address: LASER, expectText: LASER_RULE, resolution: { kind: "intended" } });
    assert.equal(held.status, 409);
    assert.match(message(held.body), /another writing command is running in this project: sync/);
  } finally {
    lock.release();
  }
});

// --- Not analyzed is never clean (GIT-07, GIT-08) --------------------------------------

test("gate 2 step 6: a rewritten history is reported as a gap with both ways out; a provider that fails leaves the range not analyzed and the checkpoint unchanged", async () => {
  const dir = await synced("confirmed");
  const baseline = head(dir);
  git(dir, "commit", "-q", "--amend", "-m", "rewritten");
  const t = app(dir);
  assert.deepEqual([(await status(t)).state, (await status(t)).lastSyncedCommit, (await status(t)).ahead], ["gap", baseline, null]);

  const gap = await startSync(t);
  assert.ok(gap.run !== null);
  assert.deepEqual([gap.run.outcome, gap.preview, gap.run.usage], ["not-analyzed", null, null]);
  assert.match(gap.run.outcomeReason!, /is not an ancestor of HEAD/);
  const shown = await runOf(t, gap.run.id);
  assert.deepEqual([shown.sync, shown.run.notAnalyzed.length], [{ kind: "gap", uncommitted: [], wouldWrite: null }, 1]);
  assert.deepEqual([checkpoint(dir), (await status(t)).state, (await status(t)).held], [baseline, "gap", true]);
  // One way out: start again from HEAD.
  const reset = await startSync(t, { baseline: true });
  assert.deepEqual([reset.run!.args, reset.run!.outcome, checkpoint(dir), (await status(t)).state], [["--baseline"], "succeeded", head(dir), "up-to-date"]);
  // The other: name the commit to analyze from.
  git(dir, "commit", "-q", "--amend", "-m", "rewritten again");
  commitPatch(dir);
  assert.equal((await status(t)).state, "gap");
  const from = await syncNow(t, { from: "HEAD~1" });
  assert.deepEqual([from.run.args, from.run.outcome, from.run.counts.disputesRaised, checkpoint(dir)], [["--from=HEAD~1"], "succeeded", 1, head(dir)]);

  // The provider fails.
  const down = new FakeClaude({ stdout: "", stderr: "API Error: Connection error. getaddrinfo ENOTFOUND api.anthropic.com", code: 1 });
  const other = await synced("confirmed");
  const start = head(other);
  commitPatch(other);
  const failing = app(other, { env: down.env });
  const failed = await syncNow(failing);
  assert.deepEqual([failed.run.outcome, failed.run.counts.filesWritten, failed.inboxItems, failed.sync!.kind], ["not-analyzed", 0, 0, "range"]);
  assert.match(failed.run.notAnalyzed.map((n) => n.reason).join("\n"), /Connection error/);
  assert.deepEqual([readText(other, SPEC), checkpoint(other)], [text("document/expected-confirmed.md"), start]);
  const after = await status(failing);
  assert.deepEqual([after.state, after.ahead, after.held, after.lastRun!.outcome, after.disputes], ["ahead", 1, true, "not-analyzed", 0]);
});

test("FLOW-01: a spec file with uncommitted changes is skipped before anything is sent and said to be; allowing it, or committing it, syncs the range", async () => {
  const dir = await synced("confirmed");
  const baseline = head(dir);
  commitPatch(dir);
  writeFileSync(join(dir, SPEC), readText(dir, SPEC).replace("## Intent", "## Intent\nEdited by hand."));
  const fake = new FakeClaude({ output: JSON.parse(text("drift/response.json")) });
  const t = app(dir, { env: fake.env });
  assert.deepEqual((await status(t)).uncommittedSpecs, [SPEC]);

  const skipped = await startSync(t);
  assert.ok(skipped.run !== null);
  assert.deepEqual([skipped.run.outcome, skipped.preview!.items, fake.calls.length], ["not-analyzed", [], 0]);
  const shown = await runOf(t, skipped.run.id);
  assert.deepEqual(shown.sync, { kind: "range", uncommitted: [SPEC], wouldWrite: null });
  assert.match(shown.run.documents[0]!.message!, /uncommitted changes/);
  assert.deepEqual([checkpoint(dir), (await status(t)).held, (await status(t)).state], [baseline, true, "ahead"]);

  const allowed = await syncNow(t, { allowDirty: true });
  assert.deepEqual([allowed.run.args, allowed.run.outcome, allowed.run.counts.disputesRaised, checkpoint(dir)], [["--allow-dirty"], "succeeded", 1, head(dir)]);
  assert.ok(readText(dir, SPEC).includes("Edited by hand.") && readText(dir, SPEC).includes("[LASER-01] {disputed}"));
  assert.equal(git(dir, "status", "--porcelain", "--", SPEC).trim(), `M ${SPEC}`, "never committed, never staged");
});

test("GIT-03: changed code no document covers is listed with the folders to document", async () => {
  const dir = await synced("confirmed");
  put(dir, { "src/render/beam.ts": "export const BEAM_WIDTH = 2;\n", "src/audio/mix/zap.ts": "export const ZAP = 1;\n" });
  commitAll(dir);
  const t = app(dir, { env: { [REPLAY_VARIABLE]: join(folder({ "none.json": "[]" }), "none.json") } });
  const started = await startSync(t);
  assert.deepEqual([started.run!.outcome, started.preview!.approval, started.preview!.items], ["succeeded", "not-required", []]);
  const now = await status(t);
  assert.deepEqual([now.state, now.uncoveredPaths, now.uncoveredFolders], ["up-to-date", ["src/audio/mix/zap.ts", "src/render/beam.ts"], ["src/audio/mix", "src/render"]]);
});

// --- Automatic sync (UI-09) --------------------------------------------------------------

test("UI-09: automatic sync is off until it is turned on with the digest of what was shown, and says exactly what it would send", async () => {
  const dir = await synced("confirmed");
  const t = app(dir);
  assert.equal(SessionSchema.parse((await t.get(API.session)).body).capabilities.automaticSync, true);
  const { status: off, disclosure } = AutomaticSyncResponseSchema.parse((await t.get(API.automaticSync)).body);
  assert.deepEqual([off.enabled, off.state, off.dailyLimitUsd, off.lastAttempt], [false, "off", null, null]);
  assert.deepEqual([(await runs(t)).automatic!.state, (await status(t)).automatic.state], ["off", "off"]);
  // Off means off: HEAD moves and nothing runs.
  commitPatch(dir);
  await t.app.automaticSync.tick();
  assert.deepEqual(await automaticRuns(t), []);

  assert.deepEqual([disclosure.provider, disclosure.configured, disclosure.blocked, disclosure.pendingCommits], ["replay", true, null, 0]);
  assert.equal(AutomaticSyncResponseSchema.parse((await t.get(API.automaticSync)).body).disclosure.pendingCommits, 1, "the commits it would start with are counted");
  assert.deepEqual(disclosure.exclude, ["**/node_modules/**", "plans/**", "**/.env", "**/.env.*", "**/*.pem", "**/*.key"]);
  assert.match(disclosure.account, /SPECKEEPER_REPLAY is set/);
  assert.match(disclosure.sends.join(" "), /diff of those files.*Committed content only.*Never: spec files/s);

  // Turning it on is an act of its own: no digest, a wrong digest, no limit, and it stays off.
  for (const bad of [{ action: "enable" }, { action: "enable", consent: disclosure.digest }, { action: "enable", consent: disclosure.digest, dailyLimitUsd: 0 }, { enabled: true }]) {
    assert.equal((await t.post(API.automaticSync, bad)).status, 400, JSON.stringify(bad));
  }
  const wrong = await t.post(API.automaticSync, { action: "enable", consent: "0".repeat(32), dailyLimitUsd: 5 });
  assert.equal(wrong.status, 409);
  assert.match(message(wrong.body), /has changed since this page showed it/);
  assert.equal((await t.post(API.automaticSync, { action: "pause" })).status, 409, "there is nothing to pause");
  assert.equal((await automatic(t)).enabled, false);

  const on = await enable(t);
  assert.deepEqual([on.enabled, on.state, on.dailyLimitUsd, on.allowDirty, on.spentTodayUsd, on.nextCheckAt], [true, "watching", 5, false, 0, null]);
  // Its settings are this person's on this machine: beside the registry, and nowhere in the repository.
  const kept = JSON.parse(readFileSync(join(t.registry.file, "..", AUTOMATIC_FILE), "utf8")) as { projects: Record<string, { consent: string }> };
  assert.equal(kept.projects[t.id]!.consent, disclosure.digest);
  assert.equal(git(dir, "status", "--porcelain").trim(), "");
  assert.ok(!readText(dir, CONFIG).includes("automatic"));

  // A folder without Git has no commits to follow.
  const bare = app(realpathSync(folder({ "specs/x.md": "# x\n" })));
  const there = AutomaticSyncResponseSchema.parse((await bare.get(API.automaticSync)).body).disclosure;
  assert.match(there.blocked!, /not a Git repository/);
  assert.equal((await bare.post(API.automaticSync, { action: "enable", consent: there.digest, dailyLimitUsd: 5 })).status, 409);
});

test("gate 2 step 5: with automatic sync on, committing the patch gives an automatic run in activity and the dispute in the inbox, and resolving it through the API clears it", async () => {
  const dir = await synced("confirmed");
  const baseline = head(dir);
  const t = app(dir);
  await enable(t);
  // HEAD is where sync left it: a look finds nothing to do, records no run and remembers that it looked.
  await t.app.automaticSync.tick();
  assert.deepEqual(await automaticRuns(t), []);
  assert.deepEqual([(await automatic(t)).lastAttempt!.outcome, (await automatic(t)).head], ["up-to-date", baseline]);

  const heard: ServerEvent[] = [];
  const opened = await t.host.open(t.id);
  const send = opened.send;
  (opened as { send: typeof send }).send = (event) => {
    heard.push(ServerEventSchema.parse(event));
    send(event);
  };

  const patched = commitPatch(dir);
  await t.app.automaticSync.tick();

  const [recorded, ...others] = await automaticRuns(t);
  assert.deepEqual(others, []);
  assert.deepEqual([recorded!.command, recorded!.trigger, recorded!.outcome, recorded!.commitRange, recorded!.counts.disputesRaised], ["sync", "automatic", "succeeded", { from: baseline, to: patched }, 1]);
  // Nobody was asked, and what was sent is on the record all the same.
  assert.deepEqual([recorded!.preview!.approval, recorded!.preview!.items.length], ["approved", 6]);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
  assert.deepEqual([(await runs(t)).runs[0]!.id, checkpoint(dir)], [recorded!.id, patched]);
  const body = await inbox(t);
  assert.deepEqual([body.items[0]!.id, body.items[0]!.runId, body.items[0]!.rule!.dispute!.proposed!.text], [`dispute:${LASER}`, recorded!.id, PROPOSED.text]);
  const now = await automatic(t);
  assert.deepEqual([now.state, now.head, now.lastAttempt!.outcome, now.lastAttempt!.runId, now.lastAttempt!.head], ["watching", patched, "written", recorded!.id, patched]);
  assert.ok(heard.some((e) => e.type === "automatic-sync" && e.status.state === "running"), "an open page hears that it is running");
  // It never commits: the spec it wrote waits in the working tree.
  assert.deepEqual([head(dir), git(dir, "diff", "--cached", "--name-only")], [patched, ""]);

  // Resolved from the browser's side of the API.
  const report = await resolve(t, { kind: "intended" });
  assert.equal(report.resolved, true);
  assert.equal(readText(dir, SPEC), text("drift/expected-intended.md"));
  assert.deepEqual([(await inbox(t)).review.disputes, (await status(t)).disputes], [[], 0]);
  // Looking again finds the same HEAD and does nothing.
  await t.app.automaticSync.tick();
  assert.equal((await automaticRuns(t)).length, 1);
  // The person commits the spec: HEAD moves, and the look that follows has nothing to send.
  commitAll(dir);
  await t.app.automaticSync.tick();
  const [after] = await automaticRuns(t);
  assert.deepEqual([after!.outcome, after!.usage, after!.preview!.items, checkpoint(dir)], ["succeeded", null, [], head(dir)]);
});

test("UI-09: a checkpoint that is held does not make automatic sync run again and again; it runs when HEAD moves", async () => {
  const dir = await synced("confirmed");
  const baseline = head(dir);
  const t = app(dir);
  await enable(t);
  commitPatch(dir);
  // The spec file has an uncommitted edit, so its document is skipped and the checkpoint stays.
  writeFileSync(join(dir, SPEC), readText(dir, SPEC).replace("## Intent", "## Intent\nEdited by hand."));
  for (let i = 0; i < 3; i += 1) await t.app.automaticSync.tick();
  const first = await automaticRuns(t);
  assert.deepEqual(first.map((r) => r.outcome), ["not-analyzed"], "one attempt at this HEAD, not one per look");
  assert.equal(checkpoint(dir), baseline);
  const held = await status(t);
  assert.deepEqual([held.state, held.held, held.automatic.state, held.automatic.lastAttempt!.outcome, held.uncommittedSpecs], ["ahead", true, "watching", "not-analyzed", [SPEC]]);
  assert.match(held.automatic.lastAttempt!.reason!, /1 document was skipped/);

  // The person commits their edit: HEAD has moved, and the whole range is taken up.
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "note the intent");
  await t.app.automaticSync.tick();
  await t.app.automaticSync.tick();
  const all = await automaticRuns(t);
  assert.deepEqual(all.map((r) => r.outcome), ["succeeded", "not-analyzed"]);
  assert.deepEqual([all[0]!.commitRange, all[0]!.counts.disputesRaised, checkpoint(dir)], [{ from: baseline, to: head(dir) }, 1, head(dir)]);

  // With `allowDirty` agreed to, an uncommitted spec file is written to instead.
  const other = await synced("confirmed");
  const loose = app(other);
  assert.equal((await enable(loose, { allowDirty: true })).allowDirty, true);
  commitPatch(other);
  writeFileSync(join(other, SPEC), readText(other, SPEC).replace("## Intent", "## Intent\nEdited by hand."));
  await loose.app.automaticSync.tick();
  assert.deepEqual((await automaticRuns(loose)).map((r) => [r.outcome, r.args, r.counts.disputesRaised]), [["succeeded", ["--allow-dirty"], 1]]);
});

test("UI-09: with the daily limit reached the run is recorded as paused with the reason and sends nothing; a new day or a higher limit lets it run", async () => {
  let clock = new Date(2026, 5, 10, 14, 0, 0);
  const now = (): Date => clock;
  const fake = new FakeClaude({ output: JSON.parse(text("drift/response.json")) });
  const dir = await synced("confirmed");
  const baseline = head(dir);
  const t = testApp(dir, { env: fake.env, automatic: { now } });
  // Today's automatic runs have spent 4.99 billed and 0.02 estimated; yesterday's do not count, nor does a manual run.
  const usage = { requests: 1, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const at = (date: Date, n: number): { id: string; startedAt: string; endedAt: string } => {
    const iso = new Date(date.getTime() + n * 1000).toISOString();
    return { id: `${iso.replace(/[-:.]/g, "")}-00000${n}`, startedAt: iso, endedAt: iso };
  };
  const today = new Date(2026, 5, 10, 9, 0, 0);
  putRuns(
    dir,
    documentRun({ ...at(new Date(2026, 5, 9, 23, 0, 0), 1), command: "sync", trigger: "automatic", usage: { ...usage, costUsd: 100, costAtLeastUsd: 100, costBasis: "billed" } }),
    documentRun({ ...at(today, 2), command: "sync", trigger: "manual", usage: { ...usage, costUsd: 50, costAtLeastUsd: 50, costBasis: "billed" } }),
    documentRun({ ...at(today, 3), command: "sync", trigger: "automatic", usage: { ...usage, costUsd: 4.99, costAtLeastUsd: 4.99, costBasis: "billed" } }),
    documentRun({ ...at(today, 4), command: "sync", trigger: "automatic", usage: { ...usage, costUsd: 0.02, costAtLeastUsd: 0.02, costBasis: "estimated" } }),
  );
  const on = await enable(t, { dailyLimitUsd: 5 });
  assert.deepEqual([on.spentTodayUsd.toFixed(2), on.spendUnknown, on.dailyLimitUsd], ["5.01", false, 5]);

  const patched = commitPatch(dir);
  await t.app.automaticSync.tick();
  const [paused] = await automaticRuns(t);
  assert.deepEqual([paused!.outcome, paused!.trigger, paused!.usage, paused!.preview!.approval, paused!.counts.filesWritten], ["paused", "automatic", null, "declined", 0]);
  assert.equal(paused!.outcomeReason, "the daily limit of $5.00 for automatic sync is reached: $5.01 was spent by automatic runs today");
  assert.deepEqual([fake.calls.length, readText(dir, SPEC), checkpoint(dir)], [0, text("document/expected-confirmed.md"), baseline]);
  const state = await automatic(t);
  assert.deepEqual([state.state, state.pausedBy, state.reason, state.lastAttempt!.outcome], ["paused", "limit", paused!.outcomeReason, "paused"]);
  // It does not try again at every look.
  await t.app.automaticSync.tick();
  assert.equal((await automaticRuns(t)).filter((r) => r.outcome === "paused").length, 1);

  // A run whose own estimate would take the day past the limit does not send either.
  const raised = AutomaticSyncChangeSchema.parse((await t.post(API.automaticSync, { action: "limit", dailyLimitUsd: 5.02 })).body).status;
  assert.deepEqual([raised.dailyLimitUsd, raised.state], [5.02, "watching"]);
  await t.app.automaticSync.tick();
  const [over] = await automaticRuns(t);
  assert.equal(over!.outcome, "paused");
  assert.match(over!.outcomeReason!, /^this change is estimated at \$\d+\.\d\d, which on top of the \$5\.01 spent by automatic runs today would pass the daily limit of \$5\.02$/);
  assert.equal(fake.calls.length, 0);

  // The next day nothing has been spent yet, and the same commit is taken up.
  clock = new Date(2026, 5, 11, 8, 0, 0);
  assert.deepEqual([(await automatic(t)).spentTodayUsd, (await automatic(t)).state], [0, "watching"]);
  await t.app.automaticSync.tick();
  const [done] = await automaticRuns(t);
  assert.deepEqual([done!.outcome, done!.counts.disputesRaised, fake.calls.length, checkpoint(dir)], ["succeeded", 1, 1, patched]);
  // What it cost counts toward the new day: the stand-in bills 0.0123 a request.
  assert.deepEqual([(await automatic(t)).spentTodayUsd, (await automatic(t)).spendUnknown], [0.0123, false]);
});

test("UI-09: a replayed or unpriced run counts as nothing known, and the figure is then marked as a lower bound only when something was sent", async () => {
  const dir = await synced("confirmed");
  const t = app(dir);
  await enable(t);
  commitPatch(dir);
  await t.app.automaticSync.tick();
  // A replay sends nothing: zero requests is zero spend, not an unknown one.
  assert.deepEqual([(await automatic(t)).spentTodayUsd, (await automatic(t)).spendUnknown], [0, false]);
  const iso = new Date().toISOString();
  const sent = { requests: 2, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costBasis: null };
  const preview = (estimatedCostUsd: number | null) => ({ items: [], estimatedTokens: 10, estimatedCostUsd, approval: "approved" as const });
  putRuns(
    dir,
    // The provider said nothing: the estimate shown before sending stands in.
    documentRun({ id: `${iso.replace(/[-:.]/g, "")}-aaaaa1`, startedAt: iso, command: "sync", trigger: "automatic", usage: { ...sent, costUsd: null, costAtLeastUsd: null }, preview: preview(0.4) }),
    // Part of it is known.
    documentRun({ id: `${iso.replace(/[-:.]/g, "")}-aaaaa2`, startedAt: iso, command: "sync", trigger: "automatic", usage: { ...sent, costUsd: null, costAtLeastUsd: 0.25 }, preview: preview(9) }),
  );
  assert.deepEqual([(await automatic(t)).spentTodayUsd, (await automatic(t)).spendUnknown], [0.65, true]);
  putRuns(dir, documentRun({ id: `${iso.replace(/[-:.]/g, "")}-aaaaa3`, startedAt: iso, command: "sync", trigger: "automatic", usage: { ...sent, costUsd: null, costAtLeastUsd: null }, preview: preview(null) }));
  assert.deepEqual([(await automatic(t)).spentTodayUsd, (await automatic(t)).spendUnknown], [0.65, true]);
});

test("UI-09: while another command holds the lock automatic sync waits and records nothing, then runs; two looks at once start one run", async () => {
  const dir = await synced("confirmed");
  const t = app(dir);
  await enable(t);
  const patched = commitPatch(dir);
  const lock = acquireLock({ projectRoot: dir, specRoot: "specs" }, "document");
  try {
    await t.app.automaticSync.tick();
    assert.deepEqual((await runs(t)).runs.filter((r) => r.trigger === "automatic"), []);
    const waiting = await automatic(t);
    assert.deepEqual([waiting.state, waiting.lastAttempt], ["watching", null]);
    assert.match(waiting.deferred!, /another writing command is running in this project: document.*tries again at its next check/);
    assert.equal(readText(dir, SPEC), text("document/expected-confirmed.md"));
  } finally {
    lock.release();
  }
  await Promise.all([t.app.automaticSync.tick(), t.app.automaticSync.tick(), t.app.automaticSync.tick()]);
  const recorded = await automaticRuns(t);
  assert.deepEqual(recorded.map((r) => [r.outcome, r.commitRange!.to]), [["succeeded", patched]]);
  assert.equal((await automatic(t)).deferred, null);

  // A run a person started here and has not answered holds the lock too.
  const other = await synced("confirmed");
  const busy = app(other);
  await enable(busy);
  commitPatch(other);
  const manual = await startSync(busy);
  assert.equal(manual.run!.outcome, "running");
  await busy.app.automaticSync.tick();
  assert.deepEqual(await automaticRuns(busy), []);
  assert.match((await automatic(busy)).deferred!, /a run started here is at work/);
  await busy.post(API.approveRun, { id: manual.run!.id, approve: true });
  await ended(busy, manual.run!.id);
  // The manual run synced the commit; the look after it has nothing left to do and records no run.
  for (let i = 0; i < 40 && (await automatic(busy)).deferred !== null; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
    await busy.app.automaticSync.tick();
  }
  assert.deepEqual([await automaticRuns(busy), (await automatic(busy)).lastAttempt!.outcome], [[], "up-to-date"]);
});

test("UI-09: paused, it looks at nothing; resumed, it takes up what was committed meanwhile; turned off, it forgets", async () => {
  const dir = await synced("confirmed");
  const t = app(dir);
  await enable(t);
  const paused = AutomaticSyncChangeSchema.parse((await t.post(API.automaticSync, { action: "pause" })).body).status;
  assert.deepEqual([paused.enabled, paused.state, paused.pausedBy], [true, "paused", "person"]);
  const patched = commitPatch(dir);
  await t.app.automaticSync.tick();
  assert.deepEqual([await automaticRuns(t), readText(dir, SPEC)], [[], text("document/expected-confirmed.md")]);
  assert.equal((await automatic(t)).state, "paused");

  assert.equal(AutomaticSyncChangeSchema.parse((await t.post(API.automaticSync, { action: "resume" })).body).status.state, "watching");
  await t.app.automaticSync.tick();
  assert.deepEqual((await automaticRuns(t)).map((r) => [r.outcome, r.commitRange!.to]), [["succeeded", patched]]);

  const off = AutomaticSyncChangeSchema.parse((await t.post(API.automaticSync, { action: "disable" })).body).status;
  assert.deepEqual([off.enabled, off.state, off.lastAttempt, off.dailyLimitUsd], [false, "off", null, null]);
  commitAll(dir);
  put(dir, { "src/combat/extra.ts": "export const EXTRA = 1;\n" });
  commitAll(dir);
  await t.app.automaticSync.tick();
  assert.equal((await automaticRuns(t)).length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(t.registry.file, "..", AUTOMATIC_FILE), "utf8")).projects, {});
});

test("UI-09: automatic sync leaves a branch that upkeep follows to upkeep, says why, and takes it up again when upkeep is turned off", async () => {
  const dir = await synced("confirmed");
  const bare = join(folder(), "origin.git");
  git(dir, "clone", "-q", "--bare", dir, bare);
  git(dir, "remote", "add", "origin", bare);
  const t = app(dir);
  const env = { ...process.env, [REGISTRY_ENV]: dirname(t.registry.file) };
  const project = await resolveProject(dir);
  await turnOnUpkeep(project, await describeUpkeep(project, "main", { env }), { env });
  await enable(t);
  const baseline = checkpoint(dir);
  commitPatch(dir);
  await t.app.automaticSync.tick();
  const left = await automatic(t);
  assert.deepEqual([left.state, left.lastAttempt, (await automaticRuns(t)).length, checkpoint(dir)], ["watching", null, 0, baseline]);
  assert.match(left.deferred!, /upkeep follows main on origin .* leaves this branch to it$/);
  // Paused, it is still upkeep's.
  changeUpkeep(project, { paused: true }, { env });
  await t.app.automaticSync.tick();
  assert.match((await automatic(t)).deferred!, /upkeep is paused now$/);

  // Another branch is automatic sync's, as before.
  git(dir, "switch", "-q", "-c", "feature");
  await t.app.automaticSync.tick();
  const [run] = await automaticRuns(t);
  assert.deepEqual([run?.outcome, run?.counts.disputesRaised, (await automatic(t)).deferred], ["succeeded", 1, null]);
  commitAll(dir);

  git(dir, "switch", "-q", "main");
  await t.app.automaticSync.tick();
  assert.equal((await automaticRuns(t)).length, 1);
  await turnOffUpkeep(project, { env });
  await t.app.automaticSync.tick();
  assert.deepEqual([(await automaticRuns(t)).length, (await automatic(t)).deferred], [2, null]);
});

test("PRV-02: when what would be sent is no longer what was agreed to, automatic sync stops until it is turned on again", async () => {
  const dir = await synced("confirmed");
  const t = app(dir);
  await enable(t);
  // The exclusions change after consent was given.
  writeFileSync(join(dir, CONFIG), readText(dir, CONFIG).replace(/exclude = \[[^\]]*\]/s, 'exclude = ["**/node_modules/**"]'));
  commitAll(dir);
  commitPatch(dir);
  await t.app.automaticSync.tick();
  assert.deepEqual(await automaticRuns(t), []);
  const stale = await automatic(t);
  assert.deepEqual([stale.enabled, stale.state, stale.pausedBy], [true, "paused", "consent"]);
  assert.match(stale.reason!, /changed since automatic sync was turned on/);
  assert.equal(readText(dir, SPEC), text("document/expected-confirmed.md"));
  // Resuming is not agreeing: only turning it on again, with the new terms, is.
  await t.post(API.automaticSync, { action: "resume" });
  await t.app.automaticSync.tick();
  assert.deepEqual(await automaticRuns(t), []);
  const shown = AutomaticSyncResponseSchema.parse((await t.get(API.automaticSync)).body).disclosure;
  assert.deepEqual(shown.exclude, ["**/node_modules/**"]);
  await enable(t);
  await t.app.automaticSync.tick();
  assert.deepEqual((await automaticRuns(t)).map((r) => r.outcome), ["succeeded"]);
});

test("UI-09: a project whose folder disappears is skipped without stopping the others; a removed project loses its settings", async () => {
  const gone = await synced("confirmed");
  const kept = await synced("confirmed");
  const t = app(gone);
  const { id: other } = t.registry.add(kept);
  const at = (route: string): string => `/api/p/${other}${route.slice("/api".length)}`;
  await enable(t);
  const shown = AutomaticSyncResponseSchema.parse((await t.app.inject({ method: "GET", url: at(API.automaticSync), headers: t.page })).json()).disclosure;
  assert.equal((await t.post(at(API.automaticSync), { action: "enable", consent: shown.digest, dailyLimitUsd: 5 })).status, 200);

  commitPatch(gone);
  const patched = commitPatch(kept);
  rmSync(gone, { recursive: true, force: true });
  await t.app.automaticSync.tick();
  await t.app.automaticSync.tick();
  const there = RunListResponseSchema.parse((await t.app.inject({ method: "GET", url: at(`${API.runs}?trigger=automatic`), headers: t.page })).json());
  assert.deepEqual(there.runs.map((r) => [r.outcome, r.commitRange!.to]), [["succeeded", patched]]);
  assert.equal(readText(kept, SPEC), text("drift/expected-disputed.md"));
  assert.equal((await t.get(API.automaticSync)).status, 404, "the missing project answers nothing");
  assert.equal(existsSync(gone), false, "nothing was written where the folder was");

  // Removing a project from the list forgets its consent with it.
  assert.equal((await t.post(API.removeProject, { id: t.id })).status, 200);
  await t.app.automaticSync.tick();
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(t.registry.file, "..", AUTOMATIC_FILE), "utf8")).projects), [other]);
});

test("UI-09: with a timer it runs by itself within an interval, and closing the server stops it for good", async () => {
  const dir = await synced("confirmed");
  const registry = openRegistry(registryDir());
  const { id } = registry.add(dir);
  const host = new ProjectHost({ registry, pollMs: 50 });
  const security = createSecurity({});
  const server = buildApp({ host, security, webRoot: null, env: DRIFT, chooseFolder: null, automatic: { intervalMs: 25 } });
  let closed = false;
  try {
    const opened = await host.open(id);
    const shown = await server.automaticSync.disclosure(opened, null, true);
    const on = await server.automaticSync.change(opened, { action: "enable", consent: shown.digest, dailyLimitUsd: 5 }, true);
    assert.deepEqual([on.state, on.intervalSeconds], ["watching", 0.025]);
    const patched = commitPatch(dir);
    // Looked for every 25 ms. It is there after a few of them; the long limit is for a machine busy with other tests,
    // where the sync's own Git calls can take seconds.
    for (let i = 0; i < 1200 && checkpoint(dir) !== patched; i += 1) await new Promise((r) => setTimeout(r, 25));
    assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"), "it ran within a few intervals, without being told to look");
    const during = await server.automaticSync.status(opened);
    assert.ok(during.nextCheckAt !== null && during.lastCheckAt !== null);

    await server.close();
    closed = true;
    commitAll(dir);
    put(dir, { "src/combat/extra.ts": "export const EXTRA = 1;\n" });
    const after = commitAll(dir);
    await new Promise((r) => setTimeout(r, 200));
    await server.automaticSync.tick();
    assert.notEqual(checkpoint(dir), after, "a closed server looks at nothing");
  } finally {
    if (!closed) await server.close();
  }
});

// --- Protection (PRV-05) ------------------------------------------------------------------

test("PRV-05: every new mutation fails from another origin, without the CSRF token or the session, and changes nothing", async () => {
  const { t, dir } = await disputed();
  const { disclosure } = AutomaticSyncResponseSchema.parse((await t.get(API.automaticSync)).body);
  commitAll(dir);
  put(dir, { "src/combat/extra.ts": "export const EXTRA = 1;\n" });
  commitAll(dir);
  const before = [readText(dir, SPEC), readText(dir, SYNC_STATE_PATH), (await runs(t)).runs.length];
  const requests: [string, unknown][] = [
    [API.startRun, { command: "sync" }],
    [API.startRun, { command: "sync", baseline: true }],
    [API.resolve, { address: LASER, expectText: LASER_RULE, resolution: { kind: "intended" } }],
    [API.resolve, { address: LASER, expectText: LASER_RULE, resolution: { kind: "regression" } }],
    [API.resolve, { address: LASER, expectText: LASER_RULE, resolution: { kind: "dismiss", reason: "noise" } }],
    [API.automaticSync, { action: "enable", consent: disclosure.digest, dailyLimitUsd: 5 }],
    [API.automaticSync, { action: "pause" }],
    [API.automaticSync, { action: "disable" }],
  ];
  for (const [url, body] of requests) {
    const refused = async (name: string, headers: Record<string, string | undefined>, code: number): Promise<void> => {
      const res = await t.post(url, body, headers);
      assert.equal(res.status, code, `${url}: ${name}`);
      assert.equal(ApiErrorSchema.parse(res.body).ok, false);
    };
    await refused("cross-origin", { origin: "http://evil.example" }, 403);
    await refused("another local port", { origin: "http://127.0.0.1:9999" }, 403);
    await refused("no origin", { origin: undefined }, 403);
    await refused("cross-site fetch", { "sec-fetch-site": "cross-site" }, 403);
    await refused("no CSRF token", { [CSRF_HEADER]: undefined }, 403);
    await refused("wrong CSRF token", { [CSRF_HEADER]: "nope" }, 403);
    await refused("a form post", { "content-type": "application/x-www-form-urlencoded" }, 403);
    await refused("no session", { cookie: undefined }, 401);
    await refused("a rebound DNS name", { host: "evil.example:4747", origin: "http://evil.example:4747" }, 403);
    assert.equal((await t.post(url, { nonsense: true })).status, 400, `${url}: a body of another shape`);
  }
  assert.deepEqual([readText(dir, SPEC), readText(dir, SYNC_STATE_PATH), (await runs(t)).runs.length], before);
  assert.equal((await automatic(t)).enabled, false);
  assert.equal(existsSync(join(t.registry.file, "..", AUTOMATIC_FILE)), false);
  // The reads are a signed-in page's alone.
  for (const route of [API.syncStatus, API.automaticSync]) {
    assert.equal((await t.app.inject({ method: "GET", url: t.url(route), headers: { host: t.page["host"]! } })).statusCode, 401, route);
    assert.equal((await t.app.inject({ method: "GET", url: t.url(route), headers: { ...t.page, origin: "http://evil.example" } })).statusCode, 403, route);
  }
});
