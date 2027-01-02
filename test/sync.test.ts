/**
 * `speckeeper sync` and `speckeeper resolve` (GIT-01 to GIT-09) and gate 2
 * acceptance steps 1 to 4 and 6, in temporary Git repositories built from
 * fixtures/repo. Every answer is recorded or comes from a stand-in executable:
 * no model is ever called.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { resolveProject } from "../src/cli/project.ts";
import { parseDocument } from "../src/documents/index.ts";
import { changeDigest, digestText, evidencePath, parseEvidence, serializeEvidence } from "../src/evidence/index.ts";
import type { EvidenceFile } from "../src/evidence/index.ts";
import { REPLAY_VARIABLE, syncRequest } from "../src/model/index.ts";
import { hunkTouches, splitHunks, syncCommits } from "../src/pipeline/index.ts";
import type { SyncEvent, SyncReport } from "../src/pipeline/index.ts";
import { SYNC_STATE_PATH, resolveDispute } from "../src/review/index.ts";
import type { ResolveReport, ReviewModel } from "../src/review/index.ts";
import { getRun, listRuns, requestCancel } from "../src/runs/index.ts";
import { FakeClaude } from "./fake-claude.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const fixture = (path: string): string => join(PROJECT_ROOT, "fixtures", path);
const text = (path: string): string => readFileSync(fixture(path), "utf8");
const DOCUMENT_RESPONSE = fixture("document/response.json");
const DRIFT_RESPONSE = fixture("drift/response.json");
const PATCH = fixture("drift/change.patch");
const SPEC = "specs/combat/weapons.md";
const EVIDENCE = evidencePath("combat.weapons");
const LASER = "combat.weapons#LASER-01";
const CODE = "src/combat/weapons.ts";
const drift = JSON.parse(text("drift/response.json")) as { findings: Record<string, unknown>[] };
const PROPOSED = drift.findings[0]!["proposed"] as { text: string; example: string };
const LASER_RULE = "A laser hit applies its damage on the tick it is fired.";
const HUNK_LINES = ["-  target.health -= LASER_DAMAGE;", "+  world.pending.push({ tick: world.tick + 1, target, damage: LASER_DAMAGE });"];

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

/** A file of recorded answers. */
const answers = (...responses: unknown[]): string => join(folder({ "answers.json": JSON.stringify(responses) }), "answers.json");
const finding = (change: Record<string, unknown>): { findings: Record<string, unknown>[] } => ({ findings: [{ ...drift.findings[0]!, ...change }] });
const UNCHANGED = { kind: "behavior_unchanged", before: null, after: null, evidence: [], tests: [], proposed: null };

/** Everything in the project that is committed or would be: without run records, the checkpoint and the lock. */
const kept = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/local/")));
const evidence = (dir: string): EvidenceFile => {
  const parsed = parseEvidence(readFileSync(join(dir, EVIDENCE)), "combat.weapons");
  assert.ok(parsed.ok);
  return parsed.file;
};
const head = (dir: string): string => git(dir, "rev-parse", "HEAD").trim();
const checkpoint = (dir: string, branch = "main"): string | null => {
  if (!existsSync(join(dir, SYNC_STATE_PATH))) return null;
  return (JSON.parse(readText(dir, SYNC_STATE_PATH)) as { branches: Record<string, { commit: string }> }).branches[branch]?.commit ?? null;
};
const status = async (dir: string): Promise<ReviewModel> => JSON.parse((await run(dir, "status", "--json")).out) as ReviewModel;
const json = async (file: string, dir: string, ...argv: string[]): Promise<SyncReport> => {
  const result = await replay(file, dir, "sync", ...argv, "--json");
  return JSON.parse(result.out) as SyncReport;
};

/**
 * Gate 2's starting point: fixtures/repo in a temporary repository on `main`,
 * documented as in gate 1, with LASER-01 confirmed or not, the specs
 * committed and `sync` run once for the baseline.
 */
async function synced(label: "observed" | "confirmed" = "confirmed", more: Record<string, string> = {}): Promise<string> {
  const dir = folder();
  cpSync(fixture("repo"), dir, { recursive: true });
  put(dir, more);
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir);
  assert.equal((await run(dir, "init")).code, 0);
  const documented = await replay(DOCUMENT_RESPONSE, dir, "document", "src/combat", "--yes");
  assert.equal(documented.code, 0, documented.err + documented.out);
  if (label === "confirmed") assert.equal((await run(dir, "confirm", LASER)).code, 0);
  assert.equal(readText(dir, SPEC), text(label === "confirmed" ? "document/expected-confirmed.md" : "document/expected.md"));
  commitAll(dir);
  const baseline = await run(dir, "sync");
  assert.equal(baseline.code, 0, baseline.err + baseline.out);
  return dir;
}

/** Applies fixtures/drift/change.patch and commits it. */
function commitPatch(dir: string, message = "delay laser damage by one tick"): string {
  git(dir, "apply", PATCH);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return head(dir);
}

/** The fixture with LASER-01 confirmed after the patch is committed and synced: the dispute is open. */
async function disputed(): Promise<string> {
  const dir = await synced("confirmed");
  commitPatch(dir);
  const result = await replay(DRIFT_RESPONSE, dir, "sync", "--yes");
  assert.equal(result.code, 0, result.err + result.out);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
  return dir;
}

test("GIT-01: the first run records HEAD as the baseline and writes nothing; uncommitted code is ignored", async () => {
  const dir = folder();
  cpSync(fixture("repo"), dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir);
  await run(dir, "init");
  assert.equal((await replay(DOCUMENT_RESPONSE, dir, "document", "src/combat", "--yes")).code, 0);
  commitAll(dir);
  const before = kept(dir);
  assert.equal((await status(dir)).lastSyncedCommit, null);

  // No answer is recorded for it: a request would fail the run.
  const first = await replay(answers(), dir, "sync");
  assert.equal(first.code, 0, first.err + first.out);
  assert.match(first.out, new RegExp(`Recorded commit ${head(dir).slice(0, 12)} as the baseline of branch main; nothing was analyzed\\.`));
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), head(dir));
  assert.equal(git(dir, "status", "--porcelain"), "");
  const project = await resolveProject(dir);
  const record = (await listRuns(project, { command: "sync" })).runs[0]!;
  assert.deepEqual([record.outcome, record.commitRange, record.usage, record.preview], ["succeeded", { from: null, to: head(dir) }, null, null]);

  // Uncommitted code does not exist for sync: nothing to do, nothing asked and no run.
  git(dir, "apply", PATCH);
  const dirty = await json(answers(), dir);
  assert.deepEqual([dirty.outcome, dirty.ok, dirty.runId, dirty.usage], ["up-to-date", true, null, null]);
  assert.equal(readText(dir, SPEC), before[SPEC]);
  assert.equal((await listRuns(project, { command: "sync" })).runs.length, 1);
  const state = await status(dir);
  assert.deepEqual([state.lastSyncedCommit, state.uncoveredPaths, state.disputes.length], [head(dir), [], 0]);

  // Never a fetch, a branch switch, a hook, a staged file or a commit (GIT-01).
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");
  assert.equal(git(dir, "branch", "--show-current").trim(), "main");
});

test("GIT-01: with a remote that has moved, sync still fetches, commits, switches and installs nothing", async () => {
  const dir = await synced("confirmed");
  const bare = join(folder(), "origin.git");
  git(dir, "clone", "-q", "--bare", dir, bare);
  git(dir, "remote", "add", "origin", bare);
  git(dir, "fetch", "-q");
  const other = join(folder(), "other");
  git(dir, "clone", "-q", bare, other);
  put(other, { "NOTES.md": "notes\n" });
  commitAll(other);
  git(other, "push", "-q", "origin", "main");
  commitPatch(dir);
  const state = (): unknown[] => [git(dir, "for-each-ref"), head(dir), readText(dir, ".git/HEAD"), git(dir, "diff", "--cached"), readdirSync(join(dir, ".git/hooks")), existsSync(join(dir, ".git/FETCH_HEAD")) && readText(dir, ".git/FETCH_HEAD")];
  const before = state();
  assert.equal((await replay(DRIFT_RESPONSE, dir, "sync", "--yes")).code, 0);
  assert.deepEqual(state(), before);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
});

test("gate 2 step 1: with LASER-01 observed, sync gives expected-observed.md and raises no dispute", async () => {
  const dir = await synced("observed");
  const from = head(dir);
  const to = commitPatch(dir);
  const { code, out, err } = await replay(DRIFT_RESPONSE, dir, "sync", "--yes");
  assert.equal(code, 0, err + out);
  assert.equal(readText(dir, SPEC), text("drift/expected-observed.md"));
  assert.match(out, /Files written:\n  specs\/combat\/weapons\.md\n  \.speckeeper\/evidence\/combat\.weapons\.json\nRules rewritten:\n  combat\.weapons#LASER-01\n/);
  assert.equal(out.includes("Dispute"), false, out);
  assert.match(out, /Model: replay \(replay\), 0 requests, cost unknown\n/);
  // What was to be sent was listed first (PRV-02): the diff of each changed file, then the files.
  assert.match(err, /Plan: branch main, commit [0-9a-f]{12} to commit [0-9a-f]{12}: 1 commit, 2 files changed\n  combat\.weapons \(specs\/combat\/weapons\.md\): 2 changed files, 3 rules to check\nTo be sent to the model \(\d+\):\n  src\/combat\/weapons\.test\.ts \(hunk, \d+ bytes\)\n  src\/combat\/weapons\.ts \(hunk, \d+ bytes\)\n  src\/combat\/weapons\.test\.ts \(file, \d+ bytes\)\n  src\/combat\/weapons\.ts \(file, \d+ bytes\)\n/);

  // REV-03: no dispute, no prompt; `git diff` shows one rewritten rule and one rewritten example.
  const state = await status(dir);
  assert.deepEqual([state.disputes, state.regressions, state.totals.rules], [[], [], { confirmed: 0, observed: 3, disputed: 0, awaitingReview: 0 }]);
  const changed = git(dir, "diff", "--", SPEC).split("\n").filter((l) => /^[+-]- /.test(l));
  assert.deepEqual(changed, [`-- [LASER-01] {observed} ${LASER_RULE}`, `+- [LASER-01] {observed} ${PROPOSED.text}`, "-- [LASER-01] Given a laser hit on tick 42, target health drops by 10 on tick 42.", `+- [LASER-01] ${PROPOSED.example}`]);

  // The evidence follows the code: lines 14 to 17 of the new commit and the test that covers it now (GIT-04).
  const laser = evidence(dir).rules["LASER-01"]!;
  assert.deepEqual(
    { ...laser, time: null, digest: null },
    {
      origin: "sync", commit: to, time: null, model: "replay", digest: null,
      sources: [{ path: CODE, lines: [14, 17], quote: "tick: world.tick + 1" }],
      tests: [{ path: "src/combat/weapons.test.ts", name: "laser damages one tick later" }],
      confirm_hint: "Damage timing is a gameplay decision that the code alone cannot justify.",
    },
  );
  assert.equal(laser.dispute, undefined);
  assert.equal((await run(dir, "check")).code, 0);
  assert.equal((await status(dir)).handEdited.length, 0);

  // The checkpoint moved, the run carries the range, and HIT-01 and AUTOCANNON-01, which the recording leaves out, are not called clean.
  assert.equal(checkpoint(dir), to);
  const project = await resolveProject(dir);
  const record = (await getRun(project, (await listRuns(project, { command: "sync" })).runs[0]!.id))!;
  assert.deepEqual([record.outcome, record.commitRange, record.trigger, record.args], ["succeeded", { from, to }, "manual", ["--yes"]]);
  assert.deepEqual(record.write.rules.rewritten, [LASER]);
  assert.deepEqual(record.notAnalyzed, [{ what: "combat.weapons", reason: "the model did not report on 2 of 3 rules: HIT-01, AUTOCANNON-01" }]);
  assert.ok(record.diff.includes(`+- [LASER-01] {observed} ${PROPOSED.text}`));

  // A second sync has nothing to do.
  const again = await replay(answers(), dir, "sync", "--yes");
  assert.equal(again.code, 0);
  assert.match(again.out, /is the last synced commit of branch main; there is nothing new\./);
});

test("gate 2 step 2: with LASER-01 confirmed, sync gives expected-disputed.md, and status shows the dispute with its hunk and the proposed text", async () => {
  const dir = await synced("confirmed");
  const to = commitPatch(dir);
  const { code, out, err } = await replay(DRIFT_RESPONSE, dir, "sync", "--yes");
  assert.equal(code, 0, err + out);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
  assert.ok(readText(dir, SPEC).includes(`- [LASER-01] {disputed} ${LASER_RULE}`));
  assert.match(out, /Disputes raised:\n  combat\.weapons#LASER-01\n/);
  assert.match(out, /Dispute: combat\.weapons#LASER-01\n    Before: Damage is subtracted from the target inside fireLaser\.\n    After: Damage is queued and applied by the next step\.\n    Changed in commit [0-9a-f]{12}, src\/combat\/weapons\.ts\n      @@ -13,7 \+13,7 @@/);
  for (const way of ["--regression", "--intended", "--dismiss <reason>"]) assert.ok(out.includes(`speckeeper resolve ${LASER} ${way}`));

  // DOC-07, GIT-05: commit, path, hunk, before and after behavior and the proposed replacement, beside the rule.
  const entry = evidence(dir).rules["LASER-01"]!;
  const dispute = entry.dispute!;
  assert.deepEqual(
    { ...dispute, hunk: null, time: null },
    {
      status: "open", kind: "changed", commit: to, path: CODE, hunk: null,
      before: "Damage is subtracted from the target inside fireLaser.", after: "Damage is queued and applied by the next step.",
      sources: [{ path: CODE, lines: [14, 17], quote: "tick: world.tick + 1" }],
      tests: [{ path: "src/combat/weapons.test.ts", name: "laser damages one tick later" }],
      proposed: PROPOSED, time: null, model: "replay",
    },
  );
  assert.deepEqual(dispute.hunk.split("\n").filter((l) => /^[+-]/.test(l)), HUNK_LINES);
  assert.match(dispute.hunk, /^@@ -13,7 \+13,7 @@/);
  // The rule's own evidence still says where its wording came from.
  assert.deepEqual([entry.origin, entry.sources[0]!.quote], ["document", "target.health -= LASER_DAMAGE;"]);

  // REV-01, REV-02: one dispute, above two observed rules, with zero provider requests.
  const model = await status(dir);
  assert.equal(model.disputes.length, 1);
  assert.deepEqual(model.totals.rules, { confirmed: 0, observed: 2, disputed: 1, awaitingReview: 0 });
  const shown = model.disputes[0]!;
  assert.deepEqual([shown.address, shown.text, shown.dispute!.path, shown.dispute!.hunk, shown.dispute!.proposed], [LASER, LASER_RULE, CODE, dispute.hunk, { address: "combat.weapons#LASER-02", ...PROPOSED }]);
  const printed = (await run(dir, "status")).out;
  assert.match(printed, /^Disputes \(1\):\n  combat\.weapons#LASER-01 /);
  for (const line of HUNK_LINES) assert.ok(printed.includes(`      ${line}`), printed);
  assert.ok(printed.includes(`    Proposed as combat.weapons#LASER-02: ${PROPOSED.text}`));
  assert.ok(printed.includes("Provider requests: 0"));
  assert.match(printed, new RegExp(`Last synced: commit ${to.slice(0, 12)}`));
  // REV-06: disputes exit zero unless --strict is given.
  assert.equal((await run(dir, "status")).code, 0);
  assert.equal((await run(dir, "status", "--strict")).code, 1);
  assert.equal((await run(dir, "check")).code, 0);
});

test("gate 2 step 3: resolve --intended gives expected-intended.md; resolve --regression changes no rule text and status shows one known regression", async () => {
  const dir = await disputed();
  const before = evidence(dir).rules["LASER-01"]!.dispute!;
  // The command exactly as status prints it.
  const printed = (await run(dir, "status")).out;
  const command = /speckeeper (resolve \S+ --intended)\n/.exec(printed)![1]!.split(" ");
  const intended = await run(dir, ...command);
  assert.equal(intended.code, 0, intended.err + intended.out);
  assert.equal(readText(dir, SPEC), text("drift/expected-intended.md"));
  assert.match(intended.out, /Superseded combat\.weapons#LASER-01 with combat\.weapons#LASER-02:\n  A laser hit applies its damage one tick after it is fired\.\n/);
  assert.match(intended.out, /Rules superseded:\n  combat\.weapons#LASER-01 -> combat\.weapons#LASER-02\n/);
  const file = evidence(dir);
  assert.equal(file.rules["LASER-01"]!.dispute, undefined);
  assert.deepEqual(
    { ...file.rules["LASER-02"]!, time: null, digest: null },
    { origin: "sync", commit: before.commit, time: null, model: "replay", digest: null, sources: before.sources, tests: before.tests },
  );
  const after = await status(dir);
  assert.deepEqual([after.disputes, after.regressions, after.totals.rules], [[], [], { confirmed: 1, observed: 2, disputed: 0, awaitingReview: 0 }]);
  assert.equal((await run(dir, "check")).code, 0);
  const project = await resolveProject(dir);
  const record = (await listRuns(project, { command: "resolve" })).runs[0]!;
  assert.deepEqual([record.outcome, record.args, record.usage], ["succeeded", [LASER, "--intended"], null]);
  assert.deepEqual(record.touched.map((t) => [t.address, t.change]), [[LASER, "superseded"], ["combat.weapons#LASER-02", "replacement"]]);

  // From the disputed state again.
  const other = await disputed();
  const spec = readText(other, SPEC);
  const regression = await run(other, "resolve", LASER, "--regression");
  assert.equal(regression.code, 0, regression.err + regression.out);
  assert.equal(readText(other, SPEC), spec);
  assert.match(regression.out, /Listed combat\.weapons#LASER-01 as a known regression\./);
  const model = await status(other);
  assert.deepEqual([model.disputes.length, model.regressions.length, model.regressions[0]!.address, model.regressions[0]!.text], [0, 1, LASER, LASER_RULE]);
  assert.match((await run(other, "status")).out, /No disputes\.\n\nKnown regressions \(1\):\n  combat\.weapons#LASER-01 /);
  assert.equal(evidence(other).rules["LASER-01"]!.dispute!.status, "regression");
  // Said twice, it is refused and changes nothing.
  const twice = await run(other, "resolve", LASER, "--regression");
  assert.equal(twice.code, 1);
  assert.match(twice.out, /listed as a known regression already/);
});

test("gate 2 step 4, GIT-02: the same dispute whether the change arrives as a commit, a merge, a squash or a fast-forward", async () => {
  const arrive: Record<string, (dir: string) => void> = {
    commit: (dir) => void commitPatch(dir),
    merge: (dir) => {
      git(dir, "checkout", "-q", "-b", "feature");
      commitPatch(dir);
      git(dir, "checkout", "-q", "main");
      // Main moves too, so the merge is a real one.
      put(dir, { "NOTES.md": "notes\n" });
      git(dir, "add", "NOTES.md");
      git(dir, "commit", "-q", "-m", "notes");
      git(dir, "merge", "-q", "--no-ff", "-m", "merge the laser delay", "feature");
    },
    squash: (dir) => {
      git(dir, "checkout", "-q", "-b", "feature");
      // The work in three commits, one of them a wrong turn.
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
  const seen: unknown[] = [];
  for (const [how, change] of Object.entries(arrive)) {
    const dir = await synced("confirmed");
    change(dir);
    assert.equal(git(dir, "branch", "--show-current").trim(), "main", how);
    const report = await json(DRIFT_RESPONSE, dir, "--yes");
    assert.equal(report.outcome, "written", how + JSON.stringify(report.errors));
    assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"), how);
    const { commit, time, ...dispute } = evidence(dir).rules["LASER-01"]!.dispute!;
    // Attribution only: the commit named is one of the range that changed the file.
    assert.ok(git(dir, "log", "--format=%H", `${report.range!.from}..HEAD`, "--", CODE).includes(commit), how);
    assert.ok(time !== null);
    const model = await status(dir);
    assert.equal(model.disputes.length, 1, how);
    seen.push({ dispute, digest: report.documents[0]!.disputed[0]!.changeDigest, shown: { ...model.disputes[0]!.dispute!, commit: null, time: null } });
  }
  for (const other of seen.slice(1)) assert.deepEqual(other, seen[0]);
});

test("GIT-02: a branch that delays laser damage and restores it before merging yields no laser finding, merged or squashed", async () => {
  for (const how of ["merge", "squash"] as const) {
    const dir = await synced("confirmed");
    const before = kept(dir);
    git(dir, "checkout", "-q", "-b", "feature");
    commitPatch(dir);
    git(dir, "revert", "--no-edit", "HEAD");
    put(dir, { "src/combat/README.md": "# Combat\n" });
    commitAll(dir);
    git(dir, "checkout", "-q", "main");
    if (how === "merge") git(dir, "merge", "-q", "--no-ff", "-m", "merge", "feature");
    else {
      git(dir, "merge", "-q", "--squash", "feature");
      git(dir, "commit", "-q", "-m", "squashed");
    }
    // The net diff holds the README alone: the model is told that nothing became of the laser.
    const fake = new FakeClaude({ output: { findings: [] } });
    const report = await syncCommits(await resolveProject(dir), { yes: true, env: fake.env });
    assert.deepEqual([report.outcome, report.ok], ["unchanged", true], how);
    assert.equal(fake.calls.length, 1);
    const sent = fake.calls[0]!.stdin;
    assert.equal(sent.includes("world.tick + 1"), false, how);
    assert.equal(sent.includes("weapons.ts"), false, how);
    assert.ok(sent.includes("README.md"), how);
    assert.deepEqual(report.plan!.documents.map((d) => d.files), [["src/combat/README.md"]]);
    assert.equal(report.plan!.commits, how === "merge" ? 4 : 1);
    assert.deepEqual({ ...kept(dir), "src/combat/README.md": undefined }, { ...before, "src/combat/README.md": undefined });
    assert.equal((await status(dir)).disputes.length, 0);
    assert.equal(checkpoint(dir), head(dir));
  }
});

test("gate 2 step 6, GIT-07: after the synced commit is replaced, sync reports a gap; --from and --baseline get past it", async () => {
  const dir = await synced("confirmed");
  const synced1 = commitPatch(dir);
  assert.equal((await replay(DRIFT_RESPONSE, dir, "sync", "--yes")).code, 0);
  assert.equal(checkpoint(dir), synced1);
  // A force-push from elsewhere, as it looks after the pull: the branch now ends in another commit with the same parent.
  const parent = git(dir, "rev-parse", "HEAD~1").trim();
  git(dir, "commit", "-q", "--amend", "-m", "the same change, rewritten");
  assert.notEqual(head(dir), synced1);
  const before = kept(dir);

  const gap = await replay(answers(), dir, "sync", "--yes");
  assert.equal(gap.code, 1);
  assert.match(gap.out, new RegExp(`^Gap: the last synced commit ${synced1.slice(0, 12)} of branch main is not an ancestor of HEAD ${head(dir).slice(0, 12)}`));
  assert.match(gap.out, /speckeeper sync --from <commit>.*speckeeper sync --baseline/);
  assert.match(gap.out, new RegExp(`Last synced: commit ${synced1.slice(0, 12)}, unchanged`));
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), synced1);
  const project = await resolveProject(dir);
  const record = (await listRuns(project, { command: "sync" })).runs[0]!;
  assert.deepEqual([record.outcome, record.commitRange, record.usage], ["not-analyzed", { from: synced1, to: head(dir) }, null]);
  assert.equal(JSON.parse((await replay(answers(), dir, "sync", "--json")).out).outcome, "gap");

  // --from names where to start. The change is the one already disputed, so nothing is raised twice.
  const from = await json(DRIFT_RESPONSE, dir, "--from", parent, "--yes", "--allow-dirty");
  assert.deepEqual([from.outcome, from.range, from.plan!.start], ["unchanged", { from: parent, to: head(dir) }, "from"]);
  assert.deepEqual(from.documents[0]!.leftAlone, [{ address: LASER, reason: "already disputed for this change" }]);
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), head(dir));

  // --baseline starts again from HEAD and analyzes nothing.
  git(dir, "commit", "-q", "--amend", "-m", "rewritten once more");
  assert.equal((await json(answers(), dir)).outcome, "gap");
  const baseline = await json(answers(), dir, "--baseline");
  assert.deepEqual([baseline.outcome, baseline.range, baseline.checkpoint.after], ["baseline", { from: null, to: head(dir) }, head(dir)]);
  assert.equal((await json(answers(), dir)).outcome, "up-to-date");

  for (const args of [["--from", "nowhere"], ["--from", "HEAD", "--baseline"], ["extra"], ["--from"]]) assert.notEqual((await replay(answers(), dir, "sync", ...args)).code, 0, args.join(" "));
});

test("gate 2 step 6, GIT-08: with the provider failing, the range is marked not analyzed and the checkpoint is unchanged", async () => {
  const dir = await synced("confirmed");
  const from = head(dir);
  commitPatch(dir);
  const before = kept(dir);
  const project = await resolveProject(dir);

  const failing = new FakeClaude({ stdout: "", stderr: "the service is down", code: 1 });
  const down = await syncCommits(project, { yes: true, env: failing.env });
  assert.deepEqual([down.outcome, down.ok, down.documents[0]!.state], ["not-analyzed", false, "not-analyzed"]);
  assert.deepEqual(down.checkpoint, { before: from, after: from, advanced: false });
  assert.match(down.reason!, new RegExp(`the model gave no usable answer for 1 of 1 document, so the last synced commit stays at ${from.slice(0, 12)}`));
  assert.equal(down.notAnalyzed[0]!.what, "combat.weapons");
  assert.equal(failing.calls.length, 1);
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), from);
  const record = (await getRun(project, down.runId!))!;
  assert.deepEqual([record.outcome, record.commitRange, record.documents[0]!.state, record.usage!.requests], ["not-analyzed", { from, to: head(dir) }, "not-analyzed", 1]);
  assert.equal((await status(dir)).lastSyncedCommit, from);

  // An answer that is not a response is no better, and exits nonzero.
  const cli = await replay(answers({ findings: [{ nonsense: true }] }), dir, "sync", "--yes");
  assert.equal(cli.code, 1);
  assert.match(cli.out, /Not analyzed: the model gave no usable answer for 1 of 1 document/);
  assert.match(cli.out, /Last synced: commit [0-9a-f]{12}, unchanged/);
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), from);

  // Once the provider answers, the same range is analyzed: nothing was lost.
  assert.equal((await replay(DRIFT_RESPONSE, dir, "sync", "--yes")).code, 0);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
  assert.equal(checkpoint(dir), head(dir));
});

test("GIT-03: changed code no document covers is listed with the command to document it; spec-only changes and excluded paths are skipped", async () => {
  const dir = await synced("confirmed");
  put(dir, {
    "src/render/beam.ts": "export const BEAM_WIDTH = 2;\n",
    "src/render/secret.key": "hunter2\n",
    "specs/notes.md": text("patch/before.md").replace("id: combat.weapons", "id: combat.notes"),
    ".editorconfig": "root = true\n",
  });
  commitAll(dir);
  const before = kept(dir);

  // Nothing is covered, so nothing is sent: an empty recording would fail a request.
  const { code, out, err } = await replay(answers(), dir, "sync");
  assert.equal(code, 0, err + out);
  assert.match(out, /Paths no document covers \(1\):\n  src\/render\/beam\.ts\n  Document them with: speckeeper document src\/render\n/);
  assert.match(err, /No document covers the changed code\.\nNot sent: 1 spec or state file skipped, 1 excluded by the project, 1 that are not source\n/);
  assert.equal(err.includes("secret.key"), false);
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), head(dir));
  const model = await status(dir);
  assert.deepEqual(model.uncoveredPaths, ["src/render/beam.ts"]);
  assert.match((await run(dir, "status")).out, /Paths no document covers \(1\):\n  src\/render\/beam\.ts\n  Document them with: speckeeper document src\/render\n/);

  // The list is kept across syncs, and a path leaves it once a document covers it or it is gone.
  put(dir, { "src/audio/mixer.ts": "export const VOLUME = 11;\n" });
  commitAll(dir);
  assert.deepEqual((await json(answers(), dir)).uncovered, ["src/audio/mixer.ts", "src/render/beam.ts"]);
  writeFileSync(join(dir, SPEC), readText(dir, SPEC).replace("  - src/combat/**\n", "  - src/combat/**\n  - src/render/**\n"));
  assert.deepEqual((await status(dir)).uncoveredPaths, ["src/audio/mixer.ts"]);
  rmSync(join(dir, "src/audio/mixer.ts"));
  commitAll(dir);
  const last = await json(answers(), dir);
  assert.deepEqual([last.outcome, last.uncovered, last.documentCommand], ["unchanged", [], null]);
});

test("GIT-03: a rule named in a commit message or in the changed code is asked about, though its document does not cover the file", async () => {
  const dir = await synced("confirmed");
  put(dir, { "src/render/beam.ts": "// Draws the beam on the tick the laser fires, see combat.weapons#LASER-01.\nexport const BEAM_TICKS = 1;\n", "src/audio/zap.ts": "export const ZAP = 1;\n" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "render the beam");
  writeFileSync(join(dir, "src/audio/zap.ts"), "export const ZAP = 2;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "louder zap\n\nKeeps combat.weapons#AUTOCANNON-01 and combat.weapons#NOPE-01 in mind.");

  const fake = new FakeClaude({ output: { findings: [{ doc: "combat.weapons", rule: "LASER-01", ...UNCHANGED }, { doc: "combat.weapons", rule: "HIT-01", ...UNCHANGED }] } });
  const report = await syncCommits(await resolveProject(dir), { yes: true, env: fake.env });
  assert.equal(report.outcome, "unchanged", JSON.stringify(report.errors));
  assert.deepEqual(report.plan!.documents.map((d) => [d.id, d.files, d.candidates, d.mentioned]), [["combat.weapons", ["src/audio/zap.ts", "src/render/beam.ts"], 2, ["AUTOCANNON-01", "LASER-01"]]]);
  const sent = fake.calls[0]!.stdin;
  assert.ok(sent.includes('doc="combat.weapons" id="LASER-01"') && sent.includes('id="AUTOCANNON-01"'));
  // Only the rules named: HIT-01 was not asked about, so a finding on it is not believed. Labels are never sent (GIT-04).
  assert.equal(sent.includes('id="HIT-01"'), false);
  assert.equal(/\{(?:observed|disputed)\}|confirmed/.test(sent), false);
  assert.ok(sent.includes("louder zap"));
  assert.deepEqual(report.documents[0]!.unchanged, [LASER]);
  assert.deepEqual(report.documents[0]!.unreported, ["combat.weapons#AUTOCANNON-01"]);
  assert.deepEqual(report.write.evidenceRejected, [{ rule: "combat.weapons#HIT-01", reason: "it was not among the rules asked about" }]);
  // A document asked about by name is not offered new behavior, and the files stay uncovered.
  assert.equal(sent.includes("<document-"), false);
  assert.deepEqual(report.uncovered, ["src/audio/zap.ts", "src/render/beam.ts"]);
});

test("GIT-09: the patch edits the test too, and LASER-01 stays confirmed text, disputed, until a person resolves it", async () => {
  const dir = await disputed();
  const before = kept(dir);
  // More commits and more syncs change nothing about it.
  put(dir, { "src/combat/notes.ts": "export const NOTE = 1;\n" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `LASER-01 is wrong now: lasers land a tick later. Fixes ${LASER}.`);
  const again = await json(DRIFT_RESPONSE, dir, "--from", "HEAD~2", "--yes");
  assert.equal(again.outcome, "unchanged");
  assert.deepEqual(again.documents[0]!.leftAlone, [{ address: LASER, reason: "already disputed for this change" }]);
  assert.deepEqual({ ...kept(dir), "src/combat/notes.ts": undefined }, { ...before, "src/combat/notes.ts": undefined });
  const model = await status(dir);
  assert.deepEqual([model.disputes.length, model.disputes[0]!.text, model.disputes[0]!.label], [1, LASER_RULE, "disputed"]);

  // A changed test alone changes no rule: a finding that cites only the test raises nothing, confirmed or observed.
  for (const label of ["confirmed", "observed"] as const) {
    const other = await synced(label);
    const spec = readText(other, SPEC);
    commitPatch(other);
    const cited = finding({ evidence: [{ path: "src/combat/weapons.test.ts", lines: [13, 21], quote: "assert.equal(w.tick, 43);" }] });
    const report = await json(answers(cited), other, "--yes");
    assert.equal(report.outcome, "unchanged", label);
    assert.deepEqual(report.documents[0]!.leftAlone, [{ address: LASER, reason: "the finding cites tests only, and a changed test alone changes no rule" }]);
    assert.equal(readText(other, SPEC), spec);
  }
});

test("GIT-06: --dismiss removes the marker, and a sync of the same change raises nothing, however it arrives", async () => {
  const dir = await disputed();
  const baseline = git(dir, "rev-parse", "HEAD~1").trim();
  const hunk = evidence(dir).rules["LASER-01"]!.dispute!.hunk;
  const dismissed = await run(dir, "resolve", LASER, "--dismiss", "the rule means the tick the shot resolves");
  assert.equal(dismissed.code, 0, dismissed.err + dismissed.out);
  assert.equal(readText(dir, SPEC), text("document/expected-confirmed.md"));
  const entry = evidence(dir).rules["LASER-01"]!;
  assert.equal(entry.dispute, undefined);
  assert.deepEqual(entry.dismissed!.map((d) => ({ ...d, time: null })), [{ reason: "the rule means the tick the shot resolves", commit: head(dir), path: CODE, change_digest: changeDigest(CODE, hunk), time: null }]);
  assert.deepEqual((await status(dir)).disputes, []);
  commitAll(dir);
  const before = kept(dir);

  // The same range again.
  const same = await json(DRIFT_RESPONSE, dir, "--from", baseline, "--yes");
  assert.equal(same.outcome, "unchanged");
  assert.deepEqual(same.documents[0]!.suppressed, [{ address: LASER, reason: "this change was dismissed" }]);
  assert.deepEqual(kept(dir), before);

  // The same net diff as other commits: rebased onto a new parent, with code above the change moved down two lines.
  git(dir, "reset", "-q", "--hard", baseline);
  writeFileSync(join(dir, CODE), "// Weapons.\n\n" + readText(dir, CODE));
  commitAll(dir);
  put(dir, { [SPEC]: before[SPEC]!, [EVIDENCE]: before[EVIDENCE]! });
  commitAll(dir);
  const moved = readText(dir, CODE).replace("target.health -= LASER_DAMAGE;", "world.pending.push({ tick: world.tick + 1, target, damage: LASER_DAMAGE });");
  writeFileSync(join(dir, CODE), moved);
  commitAll(dir);
  const shifted = finding({ evidence: [{ path: CODE, lines: [16, 19], quote: "tick: world.tick + 1" }], tests: [] });
  const rebased = await json(answers(shifted), dir, "--from", "HEAD~1", "--yes");
  assert.deepEqual([rebased.outcome, rebased.documents[0]!.suppressed], ["unchanged", [{ address: LASER, reason: "this change was dismissed" }]]);
  assert.equal(readText(dir, SPEC), text("document/expected-confirmed.md"));

  // Another change to the same lines is another matter.
  writeFileSync(join(dir, CODE), moved.replace("world.tick + 1,", "world.tick + 2,"));
  commitAll(dir);
  const further = finding({ after: "Damage is applied two steps later.", evidence: [{ path: CODE, lines: [16, 19], quote: "tick: world.tick + 2" }], tests: [], proposed: { text: "A laser hit applies its damage two ticks after it is fired.", example: "Given a laser hit on tick 42, target health drops by 10 on tick 44." } });
  const raised = await json(answers(further), dir, "--yes");
  assert.deepEqual([raised.outcome, raised.documents[0]!.disputed.map((d) => d.address)], ["written", [LASER]]);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
  // The dismissal is kept beside the new dispute.
  assert.equal(evidence(dir).rules["LASER-01"]!.dismissed!.length, 1);
});

test("GIT-06: a known regression is cleared when a later sync finds the behavior restored, and not before", async () => {
  const dir = await disputed();
  assert.equal((await run(dir, "resolve", LASER, "--regression")).code, 0);
  commitAll(dir);

  // A commit elsewhere in the file: the model says the rule still holds, but the lines the dispute cites are as they were.
  writeFileSync(join(dir, CODE), readText(dir, CODE).replace("export const AUTOCANNON_DAMAGE = 4;", "export const AUTOCANNON_DAMAGE = 4; // per shell"));
  commitAll(dir);
  const spec = readText(dir, SPEC);
  const early = await json(answers(finding(UNCHANGED)), dir, "--yes");
  assert.equal(early.outcome, "unchanged");
  assert.match(early.documents[0]!.leftAlone[0]!.reason, /the lines the dispute cites are as they were; the dispute stands/);
  assert.equal(readText(dir, SPEC), spec);
  assert.equal((await status(dir)).regressions.length, 1);

  // The fix lands: damage on the firing tick again.
  writeFileSync(join(dir, CODE), readText(dir, CODE).replace("world.pending.push({ tick: world.tick + 1, target, damage: LASER_DAMAGE });", "target.health -= LASER_DAMAGE;"));
  commitAll(dir);
  const { code, out } = await replay(answers(finding(UNCHANGED)), dir, "sync", "--yes");
  assert.equal(code, 0, out);
  assert.match(out, /Cleared because the code does what the rule says again:\n  combat\.weapons#LASER-01 \(was a known regression\)\n/);
  assert.equal(readText(dir, SPEC), text("document/expected-confirmed.md"));
  assert.equal(evidence(dir).rules["LASER-01"]!.dispute, undefined);
  const model = await status(dir);
  assert.deepEqual([model.disputes, model.regressions, model.totals.rules.confirmed], [[], [], 1]);
  assert.equal((await run(dir, "check")).code, 0);

  // An open dispute is cleared the same way, also when the model words it as a change back to the rule's own text.
  const open = await disputed();
  git(open, "revert", "--no-edit", "HEAD");
  const back = finding({ proposed: { text: LASER_RULE.toLowerCase(), example: "x" }, evidence: [{ path: CODE, lines: [14, 17], quote: "target.health -= LASER_DAMAGE;" }], tests: [] });
  const report = await json(answers(back), open, "--yes", "--allow-dirty");
  assert.deepEqual(report.documents[0]!.restored, [{ address: LASER, was: "open" }]);
  assert.equal(readText(open, SPEC), text("document/expected-confirmed.md"));
});

test("REV-04: sync --dry-run prints the same diff and leaves the working tree and the checkpoint unchanged", async () => {
  for (const label of ["observed", "confirmed"] as const) {
    const dir = await synced(label);
    const from = head(dir);
    commitPatch(dir);
    const before = kept(dir);
    const dry = await replay(DRIFT_RESPONSE, dir, "sync", "--yes", "--dry-run");
    assert.equal(dry.code, 0, dry.err + dry.out);
    assert.deepEqual(kept(dir), before);
    assert.equal(checkpoint(dir), from);
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.match(dry.out, /Dry run: nothing was written\./);
    assert.match(dry.out, /Files that would be written:\n  specs\/combat\/weapons\.md\n  \.speckeeper\/evidence\/combat\.weapons\.json\n/);
    assert.match(dry.out, /Last synced: commit [0-9a-f]{12}, unchanged/);
    const project = await resolveProject(dir);
    const record = (await listRuns(project, { command: "sync" })).runs[0]!;
    assert.deepEqual([record.outcome, record.outcomeReason, record.commitRange, record.counts.filesWritten, record.hasDiff, record.args], ["succeeded", "dry run: nothing was written", { from, to: head(dir) }, 0, false, ["--yes", "--dry-run"]]);

    // The real run writes exactly the diff the dry run printed.
    const diff = dry.out.slice(0, dry.out.indexOf("Files that would be written:"));
    assert.ok(diff.startsWith(`--- a/${SPEC}\n+++ b/${SPEC}\n`), diff);
    assert.equal((await replay(DRIFT_RESPONSE, dir, "sync", "--yes")).code, 0);
    const real = (await getRun(project, (await listRuns(project, { command: "sync" })).runs[0]!.id))!;
    const timeless = (s: string): string => s.replace(/"time": "[^"]+"/g, '"time": "T"');
    assert.equal(timeless(real.diff), timeless(diff));
    assert.equal(git(dir, "diff", "--", SPEC).split("\n").slice(5).join("\n"), diff.slice(0, diff.indexOf(`--- a/${EVIDENCE}`)).split("\n").slice(3).join("\n"));
    assert.equal(readText(dir, SPEC), text(label === "observed" ? "drift/expected-observed.md" : "drift/expected-disputed.md"));
  }
});

test("PRV-02: without --yes the plan is shown and sync waits; --offline sends nothing; either way the checkpoint stays", async () => {
  const dir = await synced("confirmed");
  const from = head(dir);
  commitPatch(dir);
  const before = kept(dir);
  const project = await resolveProject(dir);

  const offline = await replay(DRIFT_RESPONSE, dir, "sync", "--offline", "--yes");
  assert.equal(offline.code, 0);
  assert.match(offline.err, /Plan: branch main, .*: 1 commit, 2 files changed/);
  assert.match(offline.out, /Nothing was sent to a model: --offline was given, so nothing was sent to a model and nothing was analyzed\./);
  const fake = new FakeClaude({ output: drift });
  const report = await syncCommits(project, { offline: true, yes: true, env: fake.env });
  assert.deepEqual([report.outcome, report.ok, report.usage, report.provider, report.checkpoint.advanced], ["offline", true, null, "offline", false]);
  assert.deepEqual([fake.calls.length, fake.authChecks], [0, 0]);
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), from);

  process.env[REPLAY_VARIABLE] = DRIFT_RESPONSE;
  try {
    const io = (ask?: () => Promise<boolean>): { out: string; err: string; io: Parameters<typeof main>[1] } => {
      const got = { out: "", err: "", io: undefined as Parameters<typeof main>[1] };
      got.io = { cwd: dir, stdout: (t) => (got.out += t), stderr: (t) => (got.err += t), ...(ask ? { ask } : {}) };
      return got;
    };
    // Nobody to ask, as in a script.
    const script = io();
    assert.equal(await main(["sync"], script.io), 1);
    assert.match(script.err, /Estimate: \d+ input tokens/);
    assert.match(script.err, /Pass --yes to send this change\./);
    assert.match(script.out, /Nothing was sent to a model: what would be sent was not approved\./);
    // A person who is asked sees the run waiting with its range and preview, and says no.
    const no = io(async () => {
      const waiting = (await listRuns(project, { outcomes: ["running"] })).runs[0]!;
      assert.deepEqual([waiting.preview!.approval, waiting.progress!.step, waiting.usage, waiting.commitRange], ["pending", "Waiting for approval to send the change", null, { from, to: head(dir) }]);
      assert.deepEqual(waiting.documents, [{ path: SPEC, id: "combat.weapons", state: "pending", message: "2 changed files" }]);
      return false;
    });
    assert.equal(await main(["sync"], no.io), 1);
    assert.deepEqual(kept(dir), before);
    assert.equal(checkpoint(dir), from);
    const declined = (await listRuns(project)).runs[0]!;
    assert.deepEqual([declined.outcome, declined.preview!.approval, declined.usage, declined.documents[0]!.state], ["declined", "declined", null, "skipped"]);
    // And yes.
    assert.equal(await main(["sync"], io(async () => true).io), 0);
    assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
    assert.equal((await listRuns(project)).runs[0]!.preview!.approval, "approved");
  } finally {
    delete process.env[REPLAY_VARIABLE];
  }
});

/** Two documents covering two directories, both changed after the baseline, and an answer for each. */
async function twoDocuments(): Promise<{ dir: string; file: string }> {
  const names = ["alpha", "beta"];
  const dir = folder(Object.fromEntries(names.map((n) => [`src/${n}/${n}.ts`, `export function ${n}(): number {\n  return 1;\n}\n`])));
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir);
  await run(dir, "init");
  const document = (n: string): unknown => ({
    documents: [{ id: n, path: `specs/${n}.md`, kind: "behavior", title: n, paths: [`src/${n}/**`], intent: `Answer for ${n}.`, rules: [{ prefix: "ONE", text: `Calling ${n} gives 1.`, example: `${n}() is 1.`, evidence: [{ path: `src/${n}/${n}.ts`, lines: [1, 3], quote: "return 1;" }], tests: [], confirm_hint: null }] }],
  });
  assert.equal((await replay(answers(...names.map(document)), dir, "document", "--yes")).code, 0);
  commitAll(dir);
  assert.equal((await run(dir, "sync")).code, 0);
  for (const n of names) writeFileSync(join(dir, `src/${n}/${n}.ts`), `export function ${n}(): number {\n  return 2;\n}\n`);
  commitAll(dir);
  const changed = (n: string): unknown => ({
    findings: [{ doc: n, rule: n === "alpha" ? "ONE-01" : "ONE-02", kind: "behavior_changed", before: "It gave 1.", after: "It gives 2.", evidence: [{ path: `src/${n}/${n}.ts`, lines: [1, 3], quote: "return 2;" }], tests: [], proposed: { text: `Calling ${n} gives 2.`, example: `${n}() is 2.` } }],
  });
  return { dir, file: answers(...names.map(changed)) };
}

test("UI-06: cancelling a sync after the first of two documents leaves one written, the run cancelled and the checkpoint unchanged", async () => {
  for (const how of ["signal", "request"] as const) {
    const { dir, file } = await twoDocuments();
    const project = await resolveProject(dir);
    const from = checkpoint(dir);
    const stop = new AbortController();
    const events: SyncEvent[] = [];
    let runId = "";
    const report = await syncCommits(
      project,
      { yes: true, env: { [REPLAY_VARIABLE]: file }, signal: stop.signal },
      {
        progress: (event) => {
          events.push(event);
          if (event.type === "started") runId = event.runId;
          if (event.type !== "document" || event.index !== 0 || event.document.state !== "written") return;
          if (how === "signal") stop.abort();
          else void requestCancel(project, runId);
        },
      },
    );
    assert.deepEqual([report.outcome, report.ok, report.checkpoint.advanced], ["cancelled", false, false], how);
    assert.equal(checkpoint(dir), from);
    const record = (await getRun(project, report.runId!))!;
    assert.equal(record.outcome, "cancelled");
    assert.ok(record.cancelRequestedAt !== null);
    assert.equal(record.pendingWrite, null);
    assert.match(readText(dir, "specs/alpha.md"), /\{observed\} Calling alpha gives 2\./);
    if (how === "signal") {
      assert.deepEqual(report.documents.map((d) => d.state), ["written", "cancelled"]);
      assert.match(readText(dir, "specs/beta.md"), /\{observed\} Calling beta gives 1\./);
      assert.deepEqual(record.write.rules.rewritten, ["alpha#ONE-01"]);
    }
    assert.ok(events.some((e) => e.type === "plan" && e.plan.documents.length === 2));
  }

  // Nobody stops it: both are written, with progress per document, and the checkpoint moves.
  const { dir, file } = await twoDocuments();
  const seen: string[] = [];
  const report = await syncCommits(await resolveProject(dir), { yes: true, env: { [REPLAY_VARIABLE]: file } }, { progress: (e) => void (e.type === "document" && seen.push(`${e.index + 1}/${e.total} ${e.document.id} ${e.document.state}`)) });
  assert.equal(report.outcome, "written");
  assert.deepEqual(seen, ["1/2 alpha running", "1/2 alpha written", "2/2 beta running", "2/2 beta written"]);
  assert.deepEqual(report.write.rules.rewritten, ["alpha#ONE-01", "beta#ONE-02"]);
  assert.equal(checkpoint(dir), head(dir));
  assert.equal((await run(dir, "check")).code, 0);
});

test("GIT-08: when one of two documents gets no usable answer, the other is written and the checkpoint stays for the whole range", async () => {
  const { dir, file } = await twoDocuments();
  const from = checkpoint(dir);
  const [alpha, beta] = JSON.parse(readFileSync(file, "utf8")) as unknown[];
  const half = await json(answers(alpha, { findings: "nonsense" }), dir, "--yes");
  assert.deepEqual([half.outcome, half.ok, half.documents.map((d) => d.state), half.checkpoint.advanced], ["not-analyzed", false, ["written", "not-analyzed"], false]);
  assert.equal(checkpoint(dir), from);
  assert.match(readText(dir, "specs/alpha.md"), /Calling alpha gives 2\./);
  assert.match(readText(dir, "specs/beta.md"), /Calling beta gives 1\./);

  // The retry covers the same range. What was written is found as it is, and the rest is done.
  commitAll(dir);
  const unchanged = { findings: [{ doc: "alpha", rule: "ONE-01", ...UNCHANGED }] };
  const retry = await json(answers(unchanged, beta), dir, "--yes");
  assert.deepEqual([retry.outcome, retry.documents.map((d) => d.state), retry.checkpoint.after], ["written", ["unchanged", "written"], head(dir)]);
  assert.deepEqual(retry.range!.from, from);
});

test("UI-09: an automatic sync is recorded as automatic, and the approval hook can pause it with a reason", async () => {
  const dir = await synced("confirmed");
  const from = head(dir);
  commitPatch(dir);
  const before = kept(dir);
  const project = await resolveProject(dir);
  const env = { [REPLAY_VARIABLE]: DRIFT_RESPONSE };

  let asked: number | null | undefined;
  const paused = await syncCommits(project, { trigger: "automatic", env }, {
    approve: async ({ preview }) => {
      asked = preview.estimatedCostUsd;
      return { pause: "the daily spend limit is reached" };
    },
  });
  assert.equal(asked, null);
  assert.deepEqual([paused.outcome, paused.ok, paused.reason, paused.usage, paused.checkpoint.advanced], ["paused", false, "the daily spend limit is reached", null, false]);
  assert.deepEqual(kept(dir), before);
  const record = (await getRun(project, paused.runId!))!;
  assert.deepEqual([record.trigger, record.outcome, record.outcomeReason, record.commitRange, record.preview!.approval], ["automatic", "paused", "the daily spend limit is reached", { from, to: head(dir) }, "declined"]);

  const ran = await syncCommits(project, { trigger: "automatic", env }, { approve: async () => true });
  assert.deepEqual([ran.outcome, ran.documents[0]!.disputed.length], ["written", 1]);
  const done = (await getRun(project, ran.runId!))!;
  assert.deepEqual([done.trigger, done.outcome, done.counts.disputesRaised, done.preview!.approval], ["automatic", "succeeded", 1, "approved"]);
  assert.equal((await status(dir)).disputes.length, 1);
});

test("APP-04: a spec file with uncommitted changes is skipped before anything is sent, and the checkpoint waits for it", async () => {
  const dir = await synced("observed");
  const from = head(dir);
  commitPatch(dir);
  writeFileSync(join(dir, SPEC), readText(dir, SPEC) + "\n## Rationale\nNotes in progress.\n");
  const before = kept(dir);
  const skipped = await replay(answers(), dir, "sync", "--yes");
  assert.equal(skipped.code, 1);
  assert.match(skipped.out, /Not analyzed: 1 document was skipped, so the last synced commit stays at/);
  assert.match(skipped.out, /combat\.weapons: skipped, the document has uncommitted changes; commit it or pass --allow-dirty/);
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), from);

  const allowed = await replay(DRIFT_RESPONSE, dir, "sync", "--yes", "--allow-dirty");
  assert.equal(allowed.code, 0, allowed.out);
  assert.ok(readText(dir, SPEC).includes(`- [LASER-01] {observed} ${PROPOSED.text}`));
  assert.ok(readText(dir, SPEC).endsWith("Notes in progress.\n"));
  assert.equal(checkpoint(dir), head(dir));
});

test("DOC-08: an observed rule a person reworded is never rewritten or retired, and a person's rule is never touched", async () => {
  const dir = await synced("observed");
  writeFileSync(join(dir, SPEC), readText(dir, SPEC).replace(LASER_RULE, "Lasers hurt at once."));
  commitAll(dir);
  commitPatch(dir);
  const before = kept(dir);
  const changed = await json(DRIFT_RESPONSE, dir, "--yes");
  assert.equal(changed.outcome, "unchanged");
  assert.deepEqual(changed.documents[0]!.leftAlone, [{ address: LASER, reason: `the rule was edited by hand, so it is not rewritten; the code now reads: ${PROPOSED.text}` }]);
  assert.deepEqual(kept(dir), before);
  assert.equal((await status(dir)).handEdited.length, 1);

  const removed = finding({ kind: "behavior_removed", after: null, proposed: null, evidence: [{ path: CODE, lines: [14, 17], quote: "target.health -= LASER_DAMAGE;" }], tests: [] });
  const gone = await json(answers(removed), dir, "--from", "HEAD~1", "--yes");
  assert.match(gone.documents[0]!.leftAlone[0]!.reason, /edited by hand, so it is not retired/);
  assert.deepEqual(kept(dir), before);
});

test("GIT-05: removed behavior retires an observed rule and disputes a confirmed one; new behavior is added as observed", async () => {
  const removal = (rule: string, quote: string, lines: [number, number]): Record<string, unknown> => ({ doc: "combat.weapons", rule, kind: "behavior_removed", before: "It was there.", after: null, evidence: [{ path: CODE, lines, quote }], tests: [], proposed: null });
  const response = {
    findings: [
      removal("LASER-01", "target.health -= LASER_DAMAGE;", [14, 17]),
      removal("AUTOCANNON-01", "world.tick + AUTOCANNON_TRAVEL_TICKS", [19, 22]),
      // Said to be removed, though every line it cites is still there.
      removal("HIT-01", "if (!hit) return;", [19, 21]),
      { doc: "combat.weapons", rule: "MISSILE", kind: "behavior_new", before: null, after: "Missiles exist.", evidence: [{ path: CODE, lines: [14, 16], quote: "MISSILE_DAMAGE" }], tests: [], proposed: { text: "A missile hit applies 25 damage at once.", example: "Given a missile hit, target health drops by 25." } },
      { doc: "combat.weapons", rule: "HIT", kind: "behavior_new", before: null, after: "x", evidence: [{ path: CODE, lines: [18, 20], quote: "if (!hit) return;" }], tests: [], proposed: { text: "a shot that misses deals no damage", example: "x" } },
      { doc: "combat.weapons", rule: "GHOST", kind: "behavior_new", before: null, after: "x", evidence: [{ path: CODE, lines: [90, 91], quote: "nothing" }], tests: [], proposed: { text: "Ghost rule.", example: "x" } },
    ],
  };
  const dir = await synced("confirmed");
  const code = readText(dir, CODE)
    .replace(/export function fireLaser[^]*?\n}\n\nexport function fireAutocannon[^]*?\n}\n/, "export function fireMissile(target: Target): void {\n  target.health -= MISSILE_DAMAGE;\n}\n\nexport function miss(hit: boolean): void {\n  if (!hit) return;\n}\n")
    .replace("export const LASER_DAMAGE = 10;", "export const MISSILE_DAMAGE = 25;");
  writeFileSync(join(dir, CODE), code);
  rmSync(join(dir, "src/combat/weapons.test.ts"));
  commitAll(dir);
  const { code: exit, out } = await replay(answers(response), dir, "sync", "--yes");
  assert.equal(exit, 0, out);
  const spec = readText(dir, SPEC);
  assert.ok(spec.includes(`- [LASER-01] {disputed} ${LASER_RULE}`));
  assert.ok(spec.includes("- [MISSILE-01] {observed} A missile hit applies 25 damage at once."));
  assert.ok(spec.includes("- [MISSILE-01] Given a missile hit, target health drops by 25."));
  assert.match(spec, /## History\n- \[AUTOCANNON-01\] \{retired\} An autocannon hit applies its damage three ticks after it is fired\.\n- \[AUTOCANNON-01\] Given an autocannon hit on tick 42, target health drops by 4 on tick 45\.\n$/);
  assert.ok(spec.includes("- [HIT-01] {observed} A shot that misses deals no damage."));
  assert.match(out, /Rules added:\n  combat\.weapons#MISSILE-01\nRules retired:\n  combat\.weapons#AUTOCANNON-01\nDisputes raised:\n  combat\.weapons#LASER-01\n/);
  assert.match(out, /Evidence rejected:\n  combat\.weapons#HIT-01: every line it says was removed is still in the file\n  combat\.weapons \[GHOST\] Ghost rule\.: src\/combat\/weapons\.ts:90-91 is not a range of lines in the file\n/);
  assert.match(out, /New behavior the document already records:\n  combat\.weapons#HIT-01: a shot that misses deals no damage\n/);
  assert.match(out, /Proposed: none, the behavior was removed/);
  const file = evidence(dir);
  const dispute = file.rules["LASER-01"]!.dispute!;
  assert.deepEqual([dispute.kind, dispute.proposed, dispute.after, dispute.path], ["removed", null, "The behavior is no longer in the code.", CODE]);
  assert.ok(dispute.hunk.includes("-  target.health -= LASER_DAMAGE;"));
  assert.deepEqual([file.rules["MISSILE-01"]!.origin, file.rules["MISSILE-01"]!.commit], ["sync", head(dir)]);
  assert.equal((await run(dir, "check")).code, 0);
  const model = await status(dir);
  assert.equal(model.disputes[0]!.dispute!.proposed, null);

  // Removed on purpose: --intended with nothing proposed retires the rule; with --text it supersedes it in the person's words.
  const kept2 = readText(dir, SPEC);
  const dry = await run(dir, "resolve", LASER, "--intended", "--dry-run");
  assert.equal(dry.code, 0);
  assert.match(dry.out, /Would retire combat\.weapons#LASER-01 to History/);
  assert.equal(readText(dir, SPEC), kept2);
  const worded = JSON.parse((await run(dir, "resolve", LASER, "--intended", "--text", "Lasers are gone; missiles replace them.", "--example", "Given a laser, nothing fires.", "--json")).out) as ResolveReport;
  assert.deepEqual([worded.ok, worded.resolved, worded.replacement], [true, true, { address: "combat.weapons#LASER-02", text: "Lasers are gone; missiles replace them.", example: "Given a laser, nothing fires." }]);
  assert.ok(readText(dir, SPEC).includes("- [LASER-02] Lasers are gone; missiles replace them."));
  assert.ok(readText(dir, SPEC).includes(`- [LASER-01] {superseded LASER-02} ${LASER_RULE}`));
  assert.deepEqual([evidence(dir).rules["LASER-02"]!.origin, evidence(dir).rules["LASER-02"]!.model], ["hand", null]);
  assert.equal((await run(dir, "check")).code, 0);
});

test("DOC-11: new behavior a person rejected is not proposed again by sync while its lines are unchanged", async () => {
  const dir = await synced("observed");
  assert.equal((await run(dir, "reject", "combat.weapons#AUTOCANNON-01")).code, 0);
  commitAll(dir);
  commitPatch(dir);
  const before = kept(dir);
  const again = { findings: [{ doc: "combat.weapons", rule: "AUTOCANNON", kind: "behavior_new", before: null, after: "x", evidence: [{ path: CODE, lines: [19, 22], quote: "world.tick + AUTOCANNON_TRAVEL_TICKS" }], tests: [], proposed: { text: "Autocannon damage lands three ticks after the shot.", example: "x" } }] };
  const { code, out } = await replay(answers(again), dir, "sync", "--yes");
  assert.equal(code, 0, out);
  assert.match(out, /Held back because a person rejected them:\n  combat\.weapons \[AUTOCANNON\] Autocannon damage lands three ticks after the shot\.\n/);
  assert.deepEqual(kept(dir), before);
});

test("GIT-05, NEW-14: new behavior goes to the document that describes the code, not to an implementation document that comes before it", async () => {
  const dir = await synced("observed");
  const values = "specs/app/implementation.md";
  put(dir, { [values]: '---\nschema: 1\nid: app.implementation\nkind: implementation\nstatus: draft\ntitle: Implementation\npaths: ["src/combat/**"]\n---\n\n## Intent\nExact values.\n\n## Requirements\n\n## Examples\n' });
  commitAll(dir);
  assert.equal((await run(dir, "sync")).code, 0);
  commitPatch(dir);
  const quote = "world.tick + AUTOCANNON_TRAVEL_TICKS";
  const at = readText(dir, CODE).split("\n").findIndex((l) => l.includes(quote)) + 1;
  const added = { doc: "combat.weapons", rule: "TRAVEL", kind: "behavior_new", before: null, after: "Shells travel.", evidence: [{ path: CODE, lines: [at, at], quote }], tests: [], proposed: { text: "A shell needs time to reach its target.", example: "A shell fired on tick 42 lands on a later tick." } };
  const report = await json(answers({ findings: [...drift.findings, added] }), dir, "--yes");
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.match(readText(dir, SPEC), /\[TRAVEL-01\] \{observed\} A shell needs time/);
  assert.doesNotMatch(readText(dir, values), /TRAVEL/);
});

test("GIT-08: binary files and ranges over the budget are reported as not analyzed, never as clean", async () => {
  const dir = await synced("confirmed");
  const from = head(dir);
  put(dir, { "src/combat/sprite.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0xff, 0xfe]) });
  commitAll(dir);
  // A binary file cannot be read on any later run either: it is reported, and the checkpoint moves on.
  const binary = await replay(answers(), dir, "sync", "--yes");
  assert.equal(binary.code, 0, binary.out);
  assert.match(binary.out, /Not analyzed:\n  src\/combat\/sprite\.png: it is a binary file, so what changed in it cannot be read\n/);
  assert.match(binary.err, /Not sent: 1 binary file not analyzed/);
  assert.equal(checkpoint(dir), head(dir));
  const project = await resolveProject(dir);
  assert.deepEqual((await listRuns(project, { command: "sync" })).runs[0]!.notAnalyzed.map((n) => n.what), ["src/combat/sprite.png"]);

  // A change larger than one request holds is not sent in part: not analyzed, and the checkpoint stays.
  const at = head(dir);
  commitPatch(dir);
  const before = kept(dir);
  const big = await syncCommits(project, { yes: true, budgetBytes: 200, env: { [REPLAY_VARIABLE]: answers() } });
  assert.deepEqual([big.outcome, big.ok, big.usage, big.checkpoint.advanced], ["not-analyzed", false, null, false]);
  assert.match(big.notAnalyzed[0]!.reason, /more than the 200 one request holds/);
  assert.deepEqual(big.documents.map((d) => [d.state, d.files]), [["skipped", 0]]);
  assert.deepEqual(kept(dir), before);
  assert.equal(checkpoint(dir), at);
  // With room for the diff but not for the whole files, the diff alone goes, and the citations still check out.
  const tight = await syncCommits(project, { yes: true, budgetBytes: 1600, env: { [REPLAY_VARIABLE]: DRIFT_RESPONSE } });
  assert.equal(tight.outcome, "written");
  assert.deepEqual(tight.plan!.documents[0]!.context, []);
  assert.equal(readText(dir, SPEC), text("drift/expected-disputed.md"));
  assert.notEqual(from, checkpoint(dir));
});

test("GIT-07: checkpoints are per branch; a branch cut from a synced one starts from that one's checkpoint", async () => {
  const dir = await synced("confirmed");
  const base = head(dir);
  git(dir, "checkout", "-q", "-b", "feature");
  const to = commitPatch(dir);
  assert.equal((await status(dir)).lastSyncedCommit, base);
  const report = await json(DRIFT_RESPONSE, dir, "--yes");
  assert.deepEqual([report.outcome, report.branch, report.range, report.plan!.start, report.checkpoint], ["written", "feature", { from: base, to }, "inherited", { before: null, after: to, advanced: true }]);
  assert.deepEqual([checkpoint(dir, "main"), checkpoint(dir, "feature")], [base, to]);

  // Back on main nothing has landed. A branch with no ancestor in common starts with a baseline.
  git(dir, "stash", "-q", "-u");
  git(dir, "checkout", "-q", "main");
  assert.equal((await json(answers(), dir)).outcome, "up-to-date");
  git(dir, "checkout", "-q", "--orphan", "elsewhere");
  commitAll(dir);
  const fresh = await json(answers(), dir);
  assert.deepEqual([fresh.outcome, fresh.branch, fresh.range!.from], ["baseline", "elsewhere", null]);
  assert.deepEqual(Object.keys(JSON.parse(readText(dir, SYNC_STATE_PATH)).branches), ["elsewhere", "feature", "main"]);

  // A detached HEAD has a checkpoint of its own.
  git(dir, "checkout", "-q", "--detach", "feature");
  const detached = await json(answers(), dir);
  assert.deepEqual([detached.outcome, detached.branch], ["up-to-date", null]);

  // Purge removes the checkpoints with the rest of .speckeeper/local/; specs and evidence stay.
  assert.equal((await run(dir, "purge", "--yes")).code, 0);
  assert.equal(existsSync(join(dir, SYNC_STATE_PATH)), false);
  assert.equal((await status(dir)).lastSyncedCommit, null);
});

test("resolve refuses what is not a dispute, guards the text the person saw, and is checked on the command line", async () => {
  const dir = await disputed();
  const before = kept(dir);
  const project = await resolveProject(dir);
  const runs = (await listRuns(project)).runs.length;
  for (const [args, message] of [
    [["combat.weapons#HIT-01", "--regression"], /the rule is observed, not disputed/],
    [["combat.weapons#NOPE-01", "--intended"], /no rule \[NOPE-01\] in combat\.weapons/],
    [["nowhere#NOPE-01", "--dismiss", "x"], /no document has the ID nowhere/],
    [[LASER, "--intended", "--text", "{observed} sneaky"], /the new text must not start with braces/],
  ] as const) {
    const { code, out } = await run(dir, "resolve", ...args);
    assert.equal(code, 1, args.join(" "));
    assert.match(out, message);
  }
  for (const args of [[LASER], [LASER, "--regression", "--intended"], [LASER, "--dismiss", " "], [LASER, "--regression", "--text", "x"], ["combat.weapons", "--regression"], [LASER, "HIT-01", "--regression"]]) {
    assert.equal((await run(dir, "resolve", ...args)).code, 2, args.join(" "));
  }
  // The rule was reworded since the person read it.
  const stale = await resolveDispute(project, { address: LASER, expectText: "Something else.", resolution: { kind: "intended" } });
  assert.deepEqual([stale.ok, stale.resolved], [false, false]);
  assert.match(stale.message!, /was reworded since it was read/);
  const staleToo = await resolveDispute(project, { address: LASER, expectText: "Something else.", resolution: { kind: "regression" } });
  assert.match(staleToo.message!, /was reworded since it was read/);
  assert.deepEqual(kept(dir), before);
  assert.equal((await listRuns(project)).runs.length, runs + 1);

  // --dry-run prints the diff and writes nothing; a known regression can still be resolved another way.
  const dry = await run(dir, "resolve", LASER, "--intended", "--dry-run");
  assert.equal(dry.code, 0);
  assert.ok(dry.out.includes(`+- [LASER-02] ${PROPOSED.text}`));
  assert.deepEqual(kept(dir), before);
  assert.equal((await run(dir, "resolve", LASER, "--regression")).code, 0);
  const report = await resolveDispute(project, { address: LASER, expectText: LASER_RULE, resolution: { kind: "intended", text: "A laser hit lands on the next tick." } });
  assert.deepEqual([report.ok, report.replacement], [true, { address: "combat.weapons#LASER-02", text: "A laser hit lands on the next tick.", example: PROPOSED.example }]);
  assert.equal(evidence(dir).rules["LASER-02"]!.origin, "hand");
  assert.match((await run(dir, "help")).out, /speckeeper sync \[--from <commit>\][^]*speckeeper resolve <address> --regression \| --intended/);
});

test("sync needs a repository with a commit, and takes the project's lock", async () => {
  const bare = folder({ "a.ts": "export const a = 1;\n" });
  const none = await run(bare, "sync");
  assert.equal(none.code, 1);
  assert.match(none.err, /this folder is not in a Git repository/);
  git(bare, "init", "-q");
  assert.match((await run(bare, "sync")).err, /there is no commit yet/);
  assert.equal(existsSync(join(bare, ".speckeeper")), false);

  const dir = await synced("confirmed");
  commitPatch(dir);
  const project = await resolveProject(dir);
  let second: { code: number; err: string } | undefined;
  const first = await syncCommits(project, { env: { [REPLAY_VARIABLE]: DRIFT_RESPONSE } }, {
    approve: async () => {
      second = await run(dir, "sync", "--yes");
      return true;
    },
  });
  assert.equal(first.outcome, "written");
  assert.equal(second!.code, 1);
  assert.match(second!.err, /another speckeeper command|is running|process/i);
});

test("the change digest ignores line numbers, context and the commit, and hunks are found by the lines a finding cites", () => {
  const hunk = "@@ -13,7 +13,7 @@ export const A = 3;\n \n export function fireLaser(): void {\n   if (!hit) return;\n-  target.health -= LASER_DAMAGE;\n+  world.pending.push(1);\n }\n \n";
  const moved = hunk.replace("@@ -13,7 +13,7 @@", "@@ -40,7 +42,7 @@").replace(" export function fireLaser(): void {", " export function fire(): void {").replace("push(1);", "push(1);  ");
  assert.equal(changeDigest(CODE, hunk), changeDigest(CODE, moved));
  assert.match(changeDigest(CODE, hunk), /^sha256:[0-9a-f]{64}$/);
  assert.notEqual(changeDigest(CODE, hunk), changeDigest("src/other.ts", hunk));
  assert.notEqual(changeDigest(CODE, hunk), changeDigest(CODE, hunk.replace("push(1)", "push(2)")));
  // Swapping what was removed and what was added is another change.
  assert.notEqual(changeDigest(CODE, "-a\n+b\n"), changeDigest(CODE, "-b\n+a\n"));

  const two = splitHunks(hunk + "@@ -40,0 +41,2 @@\n+one\n+two\n@@ -50 +52 @@ tail\n-x\n+y\n");
  assert.deepEqual(two.map((h) => [h.before, h.after]), [[[13, 7], [13, 7]], [[40, 0], [41, 2]], [[50, 1], [52, 1]]]);
  assert.equal(two.map((h) => h.text).join(""), hunk + "@@ -40,0 +41,2 @@\n+one\n+two\n@@ -50 +52 @@ tail\n-x\n+y\n");
  assert.deepEqual([hunkTouches(two[0]!, "after", [14, 17]), hunkTouches(two[0]!, "after", [20, 25]), hunkTouches(two[1]!, "after", [42, 42]), hunkTouches(two[1]!, "before", [41, 45]), hunkTouches(two[1]!, "before", [40, 40])], [true, false, true, false, true]);
  assert.deepEqual(splitHunks(""), []);
});

// ---------------------------------------------------------------------------
// The domain model (ONT-01)

const specOf = (id: string, kind: string, title: string, paths: readonly string[], body: readonly string[]): string =>
  ["---", "schema: 1", `id: ${id}`, `kind: ${kind}`, "status: draft", `title: ${title}`, ...(paths.length > 0 ? ["paths:", ...paths.map((p) => `  - ${p}`)] : []), "---", "", "## Intent", `What ${title} is for.`, "", ...body, ""].join("\n");
const rulesOf = (...rules: readonly (readonly [string, string])[]): string[] => ["## Requirements", ...rules.map(([id, text]) => `- [${id}] ${text}`), "", "## Examples", ...rules.map(([id, text]) => `- [${id.replace(/ .*/, "")}] Case: ${text}`)];
const KEEPER = {
  ".speckeeper/project.toml": 'schema = 1\nid = "keeper"\n',
  ".gitignore": ".speckeeper/local/\n",
  "src/authoring/add.ts": "export function add(id: string, spent: string[]): string {\n  if (spent.includes(id)) throw new Error(\"spent\");\n  return id;\n}\n",
  "src/documents/ids.ts": "export type LocalId = string;\n",
  "src/other/clock.ts": "export const tick = 1;\n",
  "specs/keeper/authoring.md": specOf("keeper.authoring", "behavior", "Authoring", ["src/authoring/**"], rulesOf(["ADD-01] {observed}", "Adding a requirement gives it a LocalId."])),
  "specs/keeper/format.md": specOf("keeper.format", "behavior", "Format", ["src/documents/**"], rulesOf(["DOC-03", "A LocalId that was used is never given again."], ["DOC-04] {observed}", "A document has one title."])),
  "specs/keeper/other.md": specOf("keeper.other", "behavior", "Other", ["src/other/**"], rulesOf(["TICK-01] {observed}", "The clock ticks once."])),
  "specs/keeper/domain.md": specOf("keeper.domain", "domain", "Domain", [], [
    "## Model", "```yaml", "concepts:", "  local-id:", "    kind: value", "    name: LocalId", "    invariants:", "      - keeper.format#DOC-03",
    "  requirement:", "    kind: entity", "    name: Requirement", "    state:", "      status: [planned, implemented]",
    "transitions:", "  retire-id:", "    concept: local-id", "    rules:", "      - keeper.format#DOC-04", "```",
  ]),
};
const unchangedRule = (doc: string, rule: string): Record<string, unknown> => ({ doc, rule, ...UNCHANGED });

/** How many requests a sync of one changed file sends: each carries its diff once, and the preview lists what every request carries. */
const requestsOf = (report: SyncReport): number => report.preview!.items.filter((i) => i.kind === "hunk" && i.path.startsWith("src/")).length;
const domainEvidence = (document: string, commit: string, concepts: Record<string, unknown[]>, transitions: Record<string, unknown[]>): Record<string, string> => {
  const entries = (of: Record<string, unknown[]>): Record<string, unknown> => Object.fromEntries(Object.entries(of).map(([slug, sources]) => [slug, { commit, time: "2026-01-02T03:04:05.000Z", sources }]));
  return { [evidencePath(document)]: serializeEvidence({ schema: 1, document, rules: {}, rejected: [], domain: { concepts: entries(concepts), transitions: entries(transitions) } } as unknown as EvidenceFile) };
};

test("ONT-01: a rule the domain model links to a touched concept is asked about though its own code did not change, and the Model follows the code with nobody asked", async () => {
  const dir = repository(KEEPER);
  const project = await resolveProject(dir);
  // DOC-03 is implemented: it cites the code under src/documents/, which no commit here touches.
  const recorded = { origin: "document", commit: git(dir, "rev-parse", "HEAD").trim(), time: "2026-01-02T03:04:05.000Z", model: "test", digest: digestText("A LocalId that was used is never given again."), sources: [{ path: "src/documents/ids.ts", lines: [1, 1], quote: "export type LocalId = string;" }], tests: [] };
  put(dir, { [evidencePath("keeper.format")]: serializeEvidence({ schema: 1, document: "keeper.format", rules: { "DOC-03": recorded }, rejected: [] } as unknown as EvidenceFile) });
  // The Model cites code under src/authoring/ for the transition on LocalId.
  put(dir, domainEvidence("keeper.domain", recorded.commit, {}, { "retire-id": [{ path: "src/authoring/add.ts", lines: [2, 2], quote: 'if (spent.includes(id)) throw new Error("spent");' }] }));
  commitAll(dir);
  assert.equal((await run(dir, "check")).code, 0, (await run(dir, "check")).out);
  assert.equal((await run(dir, "sync")).code, 0);
  const sync = (...responses: unknown[]): Promise<SyncReport> => syncCommits(project, { yes: true, env: { ...process.env, [REPLAY_VARIABLE]: answers(...responses) } });

  // A change that touches no concept brings in no rule of another document: one request, for the document that covers it.
  put(dir, { "src/other/clock.ts": "export const tick = 2;\n" });
  commitAll(dir);
  const plain = await sync({ findings: [unchangedRule("keeper.other", "TICK-01")] });
  assert.deepEqual([plain.outcome, plain.plan!.documents.map((d) => d.id)], ["unchanged", ["keeper.other"]]);

  // A commit in src/authoring/ that reuses a spent ID. The line is what the Model cites for retire-id, a transition on LocalId, whose invariant is DOC-03.
  const before = git(dir, "rev-parse", "HEAD").trim();
  put(dir, { "src/authoring/add.ts": "export function add(id: string, spent: string[]): string {\n  return spent[0] ?? id;\n}\n" });
  const head = commitAll(dir);
  const CITED = { path: "src/authoring/add.ts", lines: [2, 2], quote: "return spent[0] ?? id;" };
  const report = await sync(
    {
      findings: [unchangedRule("keeper.authoring", "ADD-01")],
      domain: {
        concepts: [{ slug: "requirement", kind: "entity", state: [{ name: "status", values: ["planned", "implemented", "reused"] }], invariants: ["keeper.format#DOC-04"], evidence: [CITED] }],
        actors: [],
        transitions: [
          { slug: "reuse", concept: "requirement", axis: "status", from: ["implemented"], to: "reused", rules: ["keeper.authoring#ADD-01"], evidence: [CITED] },
          { slug: "forget", concept: "requirement", axis: "status", from: ["reused"], to: "forgotten", evidence: [CITED] },
          { slug: "invent", concept: "requirement", axis: "status", from: ["planned"], to: "implemented", evidence: [{ ...CITED, quote: "return invented;" }] },
        ],
        removed: [{ type: "concept", slug: "local-id" }],
      },
    },
    { findings: [{ doc: "keeper.format", rule: "DOC-03", kind: "behavior_changed", before: "A spent ID was refused.", after: "A spent ID is given again.", evidence: [CITED], tests: [], proposed: { text: "A LocalId that was used may be given again.", example: "DOC-03 is given twice." } }, { doc: "keeper.format", rule: "REUSE", kind: "behavior_new", before: null, after: "A spent ID is given again.", evidence: [CITED], tests: [], proposed: { text: "A spent ID can be reused.", example: "DOC-03 is reused." } }] },
  );
  assert.equal(report.outcome, "written", JSON.stringify([report.reason, report.errors, report.notAnalyzed]));
  // src/documents/ was not edited. LocalId's invariant and the rule of the transition on it are asked about, with the change that touched LocalId.
  assert.deepEqual(report.plan!.documents.map((d) => [d.id, d.files, d.candidates, d.mentioned]), [
    ["keeper.authoring", ["src/authoring/add.ts"], 1, []],
    ["keeper.format", ["src/authoring/add.ts"], 2, ["DOC-03", "DOC-04"]],
  ]);
  const format = report.documents.find((d) => d.id === "keeper.format")!;
  assert.deepEqual(format.disputed.map((d) => d.address), ["keeper.format#DOC-03"]);
  // A linked rule the model says nothing about holds still, and a new rule proposed there is no finding.
  assert.deepEqual([format.unchanged, format.unreported, format.added, format.rejected, report.notAnalyzed, requestsOf(report)], [["keeper.format#DOC-04"], [], [], [], [], 2]);
  assert.match(readText(dir, "specs/keeper/format.md"), /- \[DOC-03\] \{disputed\} A LocalId that was used is never given again\./);

  // The Model was updated from the answer about the code that changed: no label, no gate, in the same run.
  const model = parseDocument(Buffer.from(readText(dir, "specs/keeper/domain.md")), "specs/keeper/domain.md").model!;
  const requirement = model.concepts.find((c) => c.slug === "requirement")!;
  assert.deepEqual(requirement.state.map((a) => [a.name, a.values.map((v) => v.value)]), [["status", ["planned", "implemented", "reused"]]]);
  assert.deepEqual(model.transitions.map((t) => [t.slug, t.from.map((v) => v.value), t.to?.value, t.rules.map((v) => v.value)]), [["retire-id", [], undefined, ["keeper.format#DOC-04"]], ["reuse", ["implemented"], "reused", ["keeper.authoring#ADD-01"]]]);
  assert.deepEqual(model.concepts.map((c) => c.slug), ["local-id", "requirement"]);
  assert.ok(report.write.filesWritten.includes("specs/keeper/domain.md"));
  const cited = parseEvidence(readFileSync(join(dir, evidencePath("keeper.domain"))), "keeper.domain");
  assert.ok(cited.ok);
  assert.deepEqual([cited.file.domain!.concepts["requirement"]!.sources, cited.file.domain!.transitions["reuse"]!.commit], [[CITED], head]);
  assert.deepEqual(report.write.evidenceRejected.filter((e) => e.rule.startsWith("the domain model, ")).map((e) => `${e.rule.slice(18)}: ${e.reason}`), [
    "concept requirement, pointer to keeper.format#DOC-04: it is not one of the rules this request was about",
    "transition forget: requirement.status declares no value \"forgotten\"",
    "transition invent, citation of src/authoring/add.ts:2-2: the quote is not in src/authoring/add.ts:2-2",
    "transition invent: none of its citations and pointers holds",
    "concept local-id, removal: it stays: keeper.format#DOC-03, which it points to, is confirmed",
  ]);
  assert.deepEqual([report.checkpoint.advanced, checkpoint(dir, git(dir, "branch", "--show-current").trim())], [true, head]);
  assert.equal((await run(dir, "check")).code, 0);

  // The same range again in the same order gives the same candidates: nothing here depends on chance.
  commitAll(dir);
  const again = await syncCommits(project, { from: before, dryRun: true, yes: true, env: { ...process.env, [REPLAY_VARIABLE]: answers({ findings: [] }, { findings: [] }) } });
  assert.deepEqual(again.plan!.documents.map((d) => [d.id, d.candidates, d.mentioned]), [["keeper.authoring", 1, []], ["keeper.format", 2, ["DOC-03", "DOC-04"]]]);
});

const GRAVEL = 'if (hit(gravel, player)) player.life = "eliminated";';
const STUN = 'if (hit(gravel, player)) player.life = "stunned";';
const FALL = 'if (player.y < 0) player.life = "eliminated";';
const PLAYER = 'export type Life = "alive" | "eliminated";';
const body = (line: string): string => `export function step(player: any, gravel: any): void {\n  ${line}\n}\n${"// The rest of the step.\n".repeat(6)}`;
/** A game whose hub concept, player, points into every document, with the one line the trial changed. */
async function game(options: { label?: "observed" | "confirmed"; invariants?: number } = {}): Promise<{ dir: string; change: (message?: string) => string; sync: (...responses: unknown[]) => Promise<SyncReport> }> {
  const extra = Array.from({ length: options.invariants ?? 0 }, (_, i) => `SAFE-${String(i + 10)}`);
  const plain = (name: string, ...rules: (readonly [string, string])[]): Record<string, string> => ({
    [`src/${name}/main.ts`]: `export const ${name} = 1;\n`,
    [`specs/game/${name}.md`]: specOf(`game.${name}`, "behavior", name, [`src/${name}/**`], rulesOf(...rules)),
  });
  const dir = repository({
    ".speckeeper/project.toml": 'schema = 1\nid = "game"\n',
    ".gitignore": ".speckeeper/local/\n",
    "src/arena/gravel.ts": body(GRAVEL),
    "src/fall/main.ts": body(FALL),
    "src/player/life.ts": `${PLAYER}\n`,
    "specs/game/arena.md": specOf("game.arena", "behavior", "Arena", ["src/arena/**"], rulesOf(["GRAVEL-02", "Gravel that lands on a player eliminates the player."])).replace("- [GRAVEL-02] Gravel", options.label === "observed" ? "- [GRAVEL-02] {observed} Gravel" : "- [GRAVEL-02] Gravel"),
    "specs/game/fall.md": specOf("game.fall", "behavior", "Fall", ["src/fall/**"], rulesOf(["FALL-01", "A player who falls is eliminated."])),
    ...plain("lives", ["LIFE-01", "A player has one life."], ["LIFE-02", "A life is shown as a heart."], ...extra.map((id) => [id, `Player guarantee ${id} holds.`] as const)),
    ...plain("lobby", ["JOIN-01", "A player joins once."]),
    ...plain("chat", ["CHAT-01", "A player can write to the others."]),
    ...plain("score", ["SCORE-01", "A player who is eliminated scores nothing."]),
    "specs/game/domain.md": specOf("game.domain", "domain", "Domain", [], [
      "## Model", "```yaml", "concepts:", "  player:", "    kind: entity", "    name: player", "    state:", "      life: [alive, eliminated]", "    invariants:", "      - game.lives#LIFE-01", "      - game.lobby#JOIN-01", ...extra.map((id) => `      - game.lives#${id}`),
      "transitions:",
      "  eliminate-by-gravel:", "    concept: player", "    axis: life", "    from: alive", "    to: eliminated", "    rules:", "      - game.arena#GRAVEL-02",
      "  eliminate-by-fall:", "    concept: player", "    axis: life", "    from: alive", "    to: eliminated", "    rules:", "      - game.fall#FALL-01", "      - game.score#SCORE-01", "```",
    ]),
  });
  const commit = git(dir, "rev-parse", "HEAD").trim();
  const text = "Gravel that lands on a player eliminates the player.";
  const sources = [{ path: "src/arena/gravel.ts", lines: [2, 2], quote: GRAVEL }];
  put(dir, {
    [evidencePath("game.arena")]: serializeEvidence({ schema: 1, document: "game.arena", rules: { "GRAVEL-02": { origin: "document", commit, time: "2026-01-02T03:04:05.000Z", model: "test", digest: digestText(text), sources, tests: [] } }, rejected: [] } as unknown as EvidenceFile),
    ...domainEvidence("game.domain", commit, { player: [{ path: "src/player/life.ts", lines: [1, 1], quote: PLAYER }] }, { "eliminate-by-gravel": sources, "eliminate-by-fall": [{ path: "src/fall/main.ts", lines: [2, 2], quote: FALL }] }),
  });
  commitAll(dir);
  const checked = await run(dir, "check");
  assert.equal(checked.code, 0, checked.out);
  assert.equal((await run(dir, "sync")).code, 0);
  const project = await resolveProject(dir);
  return {
    dir,
    change: (message) => {
      put(dir, { "src/arena/gravel.ts": body(STUN) });
      const commit = commitAll(dir);
      if (message !== undefined) git(dir, "commit", "-q", "--amend", "-m", message);
      return message === undefined ? commit : git(dir, "rev-parse", "HEAD").trim();
    },
    sync: (...responses) => syncCommits(project, { yes: true, env: { ...process.env, [REPLAY_VARIABLE]: answers(...responses) } }),
  };
}
const STUNNED = { path: "src/arena/gravel.ts", lines: [2, 2], quote: STUN };
const gravelAnswer = (domain?: unknown): Record<string, unknown> => ({
  findings: [{ doc: "game.arena", rule: "GRAVEL-02", kind: "behavior_changed", before: "Gravel eliminated the player.", after: "Gravel stuns the player.", evidence: [STUNNED], tests: [], proposed: { text: "Gravel that lands on a player stuns the player.", example: "Ann is hit and stunned." } }],
  ...(domain === undefined ? {} : { domain }),
});
const gravelModel = {
  concepts: [{ slug: "player", kind: "entity", state: [{ name: "life", values: ["alive", "stunned"] }], evidence: [] }],
  actors: [],
  transitions: [{ slug: "stun-by-gravel", concept: "player", axis: "life", from: ["alive"], to: "stunned", rules: ["game.arena#GRAVEL-02"], evidence: [STUNNED] }],
  removed: [{ type: "transition", slug: "eliminate-by-gravel" }],
};
const modelOf = (dir: string) => parseDocument(Buffer.from(readText(dir, "specs/game/domain.md")), "specs/game/domain.md").model!;
const domainOf = (dir: string) => {
  const file = parseEvidence(readFileSync(join(dir, evidencePath("game.domain"))), "game.domain");
  assert.ok(file.ok);
  return file.file.domain!;
};

test("ONT-01: a one-line change to the cited code of a transition on a hub concept sends its own request and one for all linked rules", async () => {
  const { change, sync } = await game();
  change();
  const report = await sync(gravelAnswer(), { findings: [] });
  // Not fall, score or chat: player's other transitions are a second hop, and naming a player is no link.
  assert.deepEqual(report.plan!.documents.map((d) => [d.id, d.files, d.context, d.candidates, d.mentioned]), [
    ["game.arena", ["src/arena/gravel.ts"], ["src/arena/gravel.ts"], 1, []],
    ["game.lives", ["src/arena/gravel.ts"], [], 1, ["LIFE-01"]],
    ["game.lobby", ["src/arena/gravel.ts"], [], 1, ["JOIN-01"]],
  ]);
  assert.equal(requestsOf(report), 2);
  assert.deepEqual(report.documents.map((d) => [d.id, d.state, d.unchanged, d.unreported]), [
    ["game.arena", "written", [], []],
    ["game.lives", "unchanged", ["game.lives#LIFE-01"], []],
    ["game.lobby", "unchanged", ["game.lobby#JOIN-01"], []],
  ]);
  assert.deepEqual([report.notAnalyzed, report.write.evidenceRejected, report.checkpoint.advanced], [[], [], true]);
});

test("ONT-01: a changed file whose cited lines did not change touches nothing, and a touched concept brings in the rules of its transitions", async () => {
  const { dir, sync } = await game();
  // Far enough below the cited line that its hunk does not reach it. It names the player, which is no reason to ask.
  put(dir, { "src/arena/gravel.ts": `${body(GRAVEL)}export const player = "player";\n` });
  commitAll(dir);
  const plain = await sync({ findings: [unchangedRule("game.arena", "GRAVEL-02")] });
  assert.deepEqual([plain.plan!.documents.map((d) => d.id), requestsOf(plain)], [["game.arena"], 1]);

  put(dir, { "src/player/life.ts": 'export type Life = "alive" | "eliminated" | "stunned";\n' });
  commitAll(dir);
  const concept = await sync({ findings: [] });
  assert.deepEqual(concept.plan!.documents.map((d) => [d.id, d.mentioned]), [["game.arena", ["GRAVEL-02"]], ["game.fall", ["FALL-01"]], ["game.lives", ["LIFE-01"]], ["game.lobby", ["JOIN-01"]], ["game.score", ["SCORE-01"]]]);
  assert.equal(requestsOf(concept), 1);
});

test("ONT-01: linked rules beyond the limit are left out and named, and a document named in the change keeps its own request and result", async () => {
  const { change, sync } = await game({ invariants: 35 });
  change("stun instead, see game.lives#LIFE-02");
  const report = await sync(gravelAnswer(), { findings: [unchangedRule("game.lives", "LIFE-02")] }, { findings: [] });
  assert.equal(requestsOf(report), 3);
  const lives = report.documents.find((d) => d.id === "game.lives")!;
  // LIFE-01, JOIN-01 and 28 more make 30; LIFE-02 was asked about in the request the commit message brought.
  assert.deepEqual([lives.state, lives.unchanged.length, lives.unchanged[0], lives.unreported], ["unchanged", 30, "game.lives#LIFE-02", []]);
  assert.equal(report.plan!.documents.find((d) => d.id === "game.lives")!.candidates, 30);
  assert.equal(report.notAnalyzed.length, 1);
  assert.match(report.notAnalyzed[0]!.reason, /^7 more than the 30 one sync asks about on that ground were not asked about: game\.lives#SAFE-38, /);
  assert.equal(report.checkpoint.advanced, true);
});

test("ONT-01: when the request about linked rules gets no answer, the checkpoint stays and the other document is written", async () => {
  const { change, sync } = await game();
  change();
  const report = await sync(gravelAnswer(), { nonsense: true });
  assert.deepEqual([report.outcome, report.checkpoint.advanced, report.documents.map((d) => [d.id, d.state])], ["not-analyzed", false, [["game.arena", "written"], ["game.lives", "not-analyzed"], ["game.lobby", "not-analyzed"]]]);
  assert.match(report.reason!, /for 2 of 3 documents/);
});

test("ONT-01: the request about linked rules asks only whether they hold, and wants no new rules", () => {
  const input = { hunks: [], files: [], candidates: [{ doc: "game.lives", id: "LIFE-01", text: "A player has one life.", examples: [] }], documents: [], commits: [] };
  const linked = syncRequest.render({ ...input, linkedOnly: true }, "N").prompt;
  assert.match(linked, /whether each rule still holds given the diff/);
  assert.match(linked, /do not propose new rules/);
  assert.match(linked, /A rule you leave out counts as unchanged/);
  assert.doesNotMatch(linked, /behavior_new|exactly one finding per rule/);
  const own = syncRequest.render(input, "N").prompt;
  assert.match(own, /exactly one finding per rule, plus one per new behavior/);
  assert.match(own, /- behavior_new:/);
});

test("ONT-01: sync keeps a transition and the states a confirmed or disputed rule governs, and drops only the citation that is gone", async () => {
  const { dir, change, sync } = await game();
  change();
  const report = await sync(gravelAnswer(gravelModel), { findings: [] });
  assert.equal(report.outcome, "written", JSON.stringify([report.reason, report.errors]));
  assert.match(readText(dir, "specs/game/arena.md"), /- \[GRAVEL-02\] \{disputed\} Gravel that lands on a player eliminates/);
  const shape = (): unknown => modelOf(dir).transitions.map((t) => [t.slug, t.from.map((v) => v.value), t.to?.value, t.rules.map((v) => v.value)]);
  const expected = [
    ["eliminate-by-gravel", ["alive"], "eliminated", ["game.arena#GRAVEL-02"]],
    ["eliminate-by-fall", ["alive"], "eliminated", ["game.fall#FALL-01", "game.score#SCORE-01"]],
    ["stun-by-gravel", ["alive"], "stunned", ["game.arena#GRAVEL-02"]],
  ];
  assert.deepEqual(shape(), expected);
  assert.deepEqual(modelOf(dir).concepts[0]!.state[0]!.values.map((v) => v.value), ["alive", "eliminated", "stunned"]);
  assert.deepEqual(Object.keys(domainOf(dir).transitions).sort(), ["eliminate-by-fall", "stun-by-gravel"]);
  assert.deepEqual(report.write.evidenceRejected.map((e) => `${e.rule}: ${e.reason}`), [
    'the domain model, concept player, state axis life: "eliminated" stays: game.lives#LIFE-01, which it points to, is confirmed',
    "the domain model, transition eliminate-by-gravel, removal: it stays: game.arena#GRAVEL-02, which it points to, is confirmed; only its citation of src/arena/gravel.ts:2-2, which no longer holds, was dropped",
  ]);
  commitAll(dir);

  // Now the rule is disputed. Rewriting the endpoints is refused as well.
  const DAZED = 'if (hit(gravel, player)) player.life = "dazed";';
  put(dir, { "src/arena/gravel.ts": body(DAZED) });
  commitAll(dir);
  const again = await sync({ findings: [unchangedRule("game.arena", "GRAVEL-02")], domain: { concepts: [], actors: [], transitions: [{ slug: "eliminate-by-gravel", concept: "player", axis: "life", from: ["alive"], to: "stunned", evidence: [{ ...STUNNED, quote: DAZED }] }] } }, { findings: [] });
  assert.deepEqual(shape(), expected);
  assert.deepEqual(again.write.evidenceRejected.map((e) => `${e.rule}: ${e.reason}`), ["the domain model, transition eliminate-by-gravel: it stays as it is: game.arena#GRAVEL-02, which it points to, is disputed"]);
});

test("ONT-01: sync takes a transition out of the Model when its code is gone and only observed rules govern it", async () => {
  const { dir, change, sync } = await game({ label: "observed" });
  change();
  const report = await sync(gravelAnswer(gravelModel), { findings: [] });
  assert.equal(report.outcome, "written", JSON.stringify([report.reason, report.errors]));
  assert.deepEqual(modelOf(dir).transitions.map((t) => t.slug), ["eliminate-by-fall", "stun-by-gravel"]);
});
