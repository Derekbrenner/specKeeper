/**
 * `speckeeper upkeep`: turning it on, the worktree, the commit and the push
 * (UPKEEP-01 to UPKEEP-05). What it writes and the developer's copy of the
 * branch are in upkeep-audit.test.ts, which runs beside this one.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { resolveProject } from "../src/cli/project.ts";
import { REPLAY_VARIABLE } from "../src/model/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { MAX_PUSHES } from "../src/upkeep/index.ts";
import { acquireLock } from "../src/write/index.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, folder, git, put, tree } from "./temp.ts";
import { EVIDENCE, LASER, SPEC, assertTidy, audited, cannonChanged, cli, delayLaser, edit, emptyTemplate, findings, head, laserChanged, place, protect, push, show, slowCannon, theirs, unchanged, unprotect, upkeep } from "./upkeep-place.ts";

test("UPKEEP-01: off until a person turns it on for a branch of a remote, after reading what it sends, commits and pushes", async () => {
  const { dir, bare, mate } = await place(false);
  push(mate, "delay", delayLaser);
  const before = head(bare, "main");
  assert.deepEqual([(await upkeep(dir)).outcome, head(bare, "main")], ["off", before]);

  // Nobody agreed: the terms are shown and it stays off.
  const asked = await cli(dir, "--on", "main");
  assert.equal(asked.code, 1);
  for (const part of [/Sends: .*never sent/, /Commits: .*nothing in it but spec and evidence files/, /Pushes: .*straight to main on origin .*never by force/, /Pass --yes/]) assert.match(asked.err, part);
  assert.match((await cli(dir, "--status")).out, /^Upkeep is off/);

  await assert.rejects(cli(dir, "--on", "nowhere", "--yes"), /no branch nowhere on origin/);
  const on = await cli(dir, "--on", "main", "--yes");
  assert.equal(on.code, 0);
  // What was on the branch before is not audited, and turning it on again forgets nothing.
  assert.equal((await upkeep(dir)).outcome, "nothing-due");
  assert.match((await cli(dir, "--on", "main", "--yes")).out, /already/);
  assert.equal(readdirSync(dir).includes("upkeep.json"), false);
  assert.equal(git(dir, "status", "--porcelain"), "");

  assert.equal((await cli(dir, "--off")).code, 0);
  push(mate, "slow", slowCannon(5));
  assert.equal((await upkeep(dir)).outcome, "off");
  assert.equal(git(dir, "for-each-ref", "refs/speckeeper"), "");
});

test("UPKEEP-01: a project without a remote cannot turn it on", async () => {
  const dir = folder();
  cpSync(await emptyTemplate(), dir, { recursive: true });
  await assert.rejects(cli(dir, "--on", "main", "--yes"), /this project has no remote/);
  assert.equal((await upkeep(dir)).outcome, "off");
});

test("UPKEEP-01: a merge a teammate pushed is audited, and a commit on local main once it is pushed", async () => {
  const { dir, bare, mate } = await place();
  git(mate, "switch", "-q", "-c", "feature");
  delayLaser(mate);
  commitAll(mate);
  git(mate, "switch", "-q", "main");
  put(mate, { "NOTES.md": "notes\n" });
  commitAll(mate);
  git(mate, "merge", "-q", "--no-ff", "-m", "merge the feature", "feature");
  git(mate, "push", "-q", "origin", "main");
  const merged = await upkeep(dir, { audit: [findings(laserChanged, unchanged("HIT-01"), unchanged("AUTOCANNON-01"))] });
  assert.deepEqual([merged.outcome, merged.disputes], ["pushed", [LASER]]);

  slowCannon(5)(dir);
  commitAll(dir);
  assert.equal((await upkeep(dir)).outcome, "nothing-due");
  git(dir, "push", "-q", "origin", "main");
  const direct = await upkeep(dir, { audit: [findings(cannonChanged(5))] });
  assert.equal(direct.outcome, "pushed");
  assert.match(show(bare, "main", SPEC), /damage 5 ticks after/);
});

test("UPKEEP-02: it fetches, audits what is due and exits; at once again nothing is due and nothing is sent", async () => {
  const { dir, bare, mate } = await place();
  push(mate, "delay", delayLaser);
  push(mate, "notes", (d) => put(d, { "NOTES.md": "notes\n" }));
  push(mate, "slow", slowCannon(5));
  const first = await upkeep(dir, { audit: [findings(laserChanged, cannonChanged(5), unchanged("HIT-01"))] });
  assert.deepEqual([first.outcome, first.ok, first.due], ["pushed", true, { commits: 0, renewal: false, rechecks: false }]);
  assert.equal(await audited(dir), head(bare, "main"));

  const project = await resolveProject(dir);
  const runs = (await listRuns(project, { command: "upkeep" })).runs;
  assert.deepEqual(runs.map((r) => [r.id, r.outcome, r.trigger]), [[first.runs[0], "succeeded", "automatic"]]);
  const again = await cli(dir);
  assert.equal(again.code, 0);
  assert.match(again.out, /^Nothing due: .*Nothing was sent to a model\./);
  assert.equal((await listRuns(project, { command: "upkeep" })).runs.length, 1);
  assert.match((await cli(dir, "--status")).out, /Nothing due as of the last fetch/);
  assertTidy(dir);
});

test("UPKEEP-03: a half-edited spec, staged files, the branch and the stash are left byte for byte", async () => {
  const { dir, bare, mate } = await place();
  writeFileSync(join(dir, "README.md"), "stashed\n");
  git(dir, "add", "-A");
  git(dir, "stash", "-q");
  git(dir, "switch", "-q", "-c", "feature");
  put(dir, { "a.txt": "a\n", "b.txt": "b\n" });
  git(dir, "add", "a.txt", "b.txt");
  edit(dir, SPEC, "Resolve weapon fire", "Half of an ed");
  const before = theirs(dir);
  const base = push(mate, "delay", delayLaser);

  // A command at work in the checkout is not waited for, and does not wait: the audit has a lock of its own.
  const lock = acquireLock(await resolveProject(dir), "document");
  const report = await upkeep(dir, { audit: [findings(laserChanged, unchanged("HIT-01"), unchanged("AUTOCANNON-01"))] });
  lock.release();
  assert.equal(report.outcome, "pushed", report.reason ?? "");
  assert.deepEqual(git(bare, "diff", "--name-only", base, "main").trim().split("\n").sort(), [EVIDENCE, SPEC]);
  assert.deepEqual(theirs(dir), before);
  assertTidy(dir);
});

test("UPKEEP-03: the worktree is removed and nothing changes when the run fails or is stopped", async () => {
  const { dir, bare, mate } = await place();
  push(mate, "delay", delayLaser);
  const before = [theirs(dir), head(dir), head(bare, "main"), await audited(dir)];
  const failed = await upkeep(dir);
  assert.deepEqual([failed.outcome, failed.ok, failed.due.commits], ["not-analyzed", false, 1]);
  assertTidy(dir);

  const stop = new AbortController();
  const stopped = await upkeep(dir, { audit: [findings(laserChanged)] }, (step) => step === "renew" && stop.abort(), { signal: stop.signal });
  assert.deepEqual([stopped.outcome, stopped.due.commits], ["cancelled", 1]);
  assertTidy(dir);
  assert.deepEqual([theirs(dir), head(dir), head(bare, "main"), await audited(dir)], before);
  // Both runs are in the project's own list all the same.
  assert.equal((await listRuns(await resolveProject(dir), { command: "upkeep" })).runs.length, 2);
  assert.match((await cli(dir, "--status")).out, /Due: 1 commit\.\n[\s\S]*Last run: .*cancelled/);
});

test("UPKEEP-03: what a killed run left is removed by the next one, and no other worktree", async () => {
  const { dir, mate } = await place();
  push(mate, "delay", delayLaser);
  const own = join(folder(), "speckeeper-upkeep-mine", "tree");
  git(dir, "worktree", "add", "-q", "--detach", own);
  const script = join(folder(), "killed.ts");
  const at = (path: string): string => JSON.stringify(pathToFileURL(join(PROJECT_ROOT, path)).href);
  writeFileSync(script, `
    import { runUpkeep } from ${at("src/upkeep/index.ts")};
    import { resolveProject } from ${at("src/cli/project.ts")};
    await runUpkeep(await resolveProject(${JSON.stringify(dir)}), { progress: ({ step }) => { if (step === "renew") process.kill(process.pid, "SIGKILL"); } });
  `);
  const answers = join(folder({ "answers.json": JSON.stringify([findings(laserChanged)]) }), "answers.json");
  const killed = spawnSync(process.execPath, [script], { env: { ...process.env, [REPLAY_VARIABLE]: answers }, encoding: "utf8" });
  assert.equal(killed.signal, "SIGKILL", killed.stderr);
  assert.equal(git(dir, "worktree", "list").trim().split("\n").length, 3);

  const next = await upkeep(dir, { audit: [findings(laserChanged)] });
  assert.equal(next.outcome, "pushed", next.reason ?? "");
  // The killed run's record was saved from the folder before it went.
  assert.equal((await listRuns(await resolveProject(dir), { command: "upkeep" })).runs.length, 2);
  assert.ok(existsSync(join(own, SPEC)));
  git(dir, "worktree", "remove", "--force", own);
  assertTidy(dir);
});

test("UPKEEP-04: one commit with only spec and evidence files, straight to the branch, naming the range, the run and the dispute", async () => {
  const { dir, bare, mate } = await place();
  const from = head(bare, "main");
  // Hooks of the person and the project stay out of it.
  for (const hook of ["pre-commit", "commit-msg", "pre-push", "post-checkout", "post-merge", "reference-transaction"]) {
    writeFileSync(join(dir, ".git/hooks", hook), `#!/bin/sh\necho ${hook} >> ${JSON.stringify(join(dir, ".git/ran"))}\nexit 1\n`);
    chmodSync(join(dir, ".git/hooks", hook), 0o755);
  }
  git(dir, "config", "hook.mine.command", `echo config >> ${JSON.stringify(join(dir, ".git/ran"))}; exit 1`);
  git(dir, "config", "hook.mine.event", "pre-commit");
  push(mate, "a1", delayLaser);
  const to = push(mate, "c3", (d) => put(d, { "src/combat/notes.ts": "export const NOTE = 1;\n" }));
  const report = await upkeep(dir, { audit: [findings(laserChanged)] });
  assert.equal(report.outcome, "pushed", report.reason ?? "");
  assert.equal(existsSync(join(dir, ".git/ran")), false);

  assert.equal(git(bare, "rev-list", "--count", `${to}..main`).trim(), "1");
  assert.equal(head(bare, "main^"), to);
  assert.equal(head(bare, "main"), report.commit);
  assert.deepEqual(git(bare, "show", "--format=", "--name-only", "main").trim().split("\n").sort(), [EVIDENCE, SPEC]);
  const message = git(bare, "show", "-s", "--format=%B", "main");
  for (const part of [`Commits: ${from}..${to}`, `Run: ${report.runs[0]}`, `Disputed: ${LASER}`]) assert.ok(message.includes(part), message);
  assert.deepEqual(git(bare, "for-each-ref", "--format=%(refname)").trim(), "refs/heads/main");
});

test("UPKEEP-05: a branch that moved during the audit is fetched, what was added is audited and the result pushed on top", async () => {
  const { dir, bare, mate } = await place();
  const from = head(bare, "main");
  push(mate, "delay", delayLaser);
  let d4 = "";
  const report = await upkeep(dir, { audit: [findings(laserChanged), findings(cannonChanged(5))] }, (step, attempt) => {
    if (step === "push" && attempt === 1) d4 = push(mate, "d4", slowCannon(5));
  });
  assert.deepEqual([report.outcome, report.range, report.runs.length], ["pushed", { from, to: d4 }, 2]);
  // Still one commit, with both audits in it.
  assert.equal(head(bare, "main^"), d4);
  const spec = show(bare, "main", SPEC);
  assert.match(spec, /\[LASER-01\] \{disputed\}/);
  assert.match(spec, /damage 5 ticks after/);
  const second = (await getRun(await resolveProject(dir), report.runs[1]!))!;
  assert.equal(second.commitRange?.to, d4);
  assert.notEqual(second.commitRange?.from, from);
  assert.equal(git(bare, "show", "-s", "--format=%B", "main").match(/^Run: /gm)?.length, 2);
  assertTidy(dir);
});

test("UPKEEP-05: when the added commits edit the same spec, all of it is audited again and their edit is kept", async () => {
  const { dir, bare, mate } = await place();
  push(mate, "delay", delayLaser);
  const answer = findings(laserChanged);
  const report = await upkeep(dir, { audit: [answer, answer] }, (step, attempt) => {
    if (step === "push" && attempt === 1) push(mate, "words", (d) => edit(d, SPEC, "Resolve weapon fire", "Turn weapon fire"));
  });
  assert.equal(report.outcome, "pushed", report.reason ?? "");
  const spec = show(bare, "main", SPEC);
  assert.match(spec, /Turn weapon fire/);
  assert.match(spec, /\[LASER-01\] \{disputed\}/);
});

test("UPKEEP-05: it gives up on a branch that keeps moving, and the commits stay due", async () => {
  const { dir, bare, mate } = await place();
  const from = await audited(dir);
  push(mate, "delay", delayLaser);
  let n = 0;
  const report = await upkeep(dir, { audit: [findings(laserChanged)] }, (step) => {
    if (step === "push") push(mate, "more specs", (d) => put(d, { [`specs/note-${(n += 1)}.md`]: "# Note\n" }));
  });
  assert.deepEqual([report.outcome, n, await audited(dir)], ["refused", MAX_PUSHES, from]);
  assert.match(report.reason!, /kept moving/);
  assert.equal(git(bare, "log", "--format=%s", "-1", "main").trim(), "more specs");
  // The audit was finished, so the next run only pushes it: an audit would find no answer here.
  assert.equal((await upkeep(dir)).outcome, "pushed");
});

test("UPKEEP-05: a protected branch refuses the push: the commits stay due with the reason, and the audit is not paid for twice", async () => {
  const { dir, bare, mate } = await place();
  const from = await audited(dir);
  const to = push(mate, "delay", delayLaser);
  protect(bare);
  const refused = await upkeep(dir, { audit: [findings(laserChanged)] });
  assert.deepEqual([refused.outcome, refused.ok, refused.commit, refused.due.commits, await audited(dir), head(bare, "main")], ["refused", false, null, 1, from, to]);
  assert.match(refused.reason!, /pre-receive hook declined; main is protected/);
  const status = (await cli(dir, "--status")).out;
  assert.match(status, /Due: 1 commit\./);
  assert.match(status, /refused: .*main is protected/);
  assert.equal(status.includes("Nothing due"), false);

  unprotect(bare);
  const later = await upkeep(dir);
  assert.deepEqual([later.outcome, later.runs, later.disputes, head(bare, "main^")], ["pushed", [], [LASER], to]);
  assert.equal(await audited(dir), head(bare, "main"));
});

test("UPKEEP-05: a rewritten branch is a gap, never forced or passed over; no credential is stored or shown", async () => {
  const { dir, bare, mate } = await place();
  put(mate, { "src/combat/other.ts": "export const OTHER = 1;\n" });
  git(mate, "add", "-A");
  git(mate, "commit", "-q", "--amend", "-m", "rewritten");
  git(mate, "push", "-q", "--force", "origin", "main");
  const tip = head(bare, "main");
  const gap = await upkeep(dir);
  assert.deepEqual([gap.outcome, gap.ok, head(bare, "main")], ["gap", false, tip]);

  // Another address under the same name is not what was agreed to.
  git(dir, "remote", "set-url", "origin", "https://dev:hunter2@example.invalid/game.git");
  const moved = await upkeep(dir);
  assert.deepEqual([moved.outcome, /address of origin has changed/.test(moved.reason!)], ["failed", true]);
  await assert.rejects(cli(dir, "--on", "main", "--yes"), (e: Error) => !e.message.includes("hunter2"));
  const home = tree(process.env["SPECKEEPER_HOME"]!);
  assert.equal(JSON.stringify(home).includes("hunter2"), false);
});

test("UPKEEP-05: commits taken off the branch during the audit are not put back by the push", async () => {
  const { dir, bare, mate } = await place();
  const from = head(bare, "main");
  push(mate, "delay", delayLaser);
  const back = await upkeep(dir, { audit: [findings(laserChanged)] }, (step, attempt) => {
    if (step === "push" && attempt === 1) git(mate, "push", "-q", "--force", "origin", `${from}:main`);
  });
  assert.deepEqual([back.outcome, back.commit, head(bare, "main"), await audited(dir)], ["nothing-due", null, from, from]);
  assertTidy(dir);
});

test("UPKEEP-05: a branch rewritten during the audit is a gap, and nothing is pushed to it", async () => {
  const { dir, bare, mate } = await place();
  const from = await audited(dir);
  push(mate, "delay", delayLaser);
  let tip = "";
  const gap = await upkeep(dir, { audit: [findings(laserChanged)] }, (step, attempt) => {
    if (step !== "push" || attempt !== 1) return;
    const orphan = git(mate, "commit-tree", "HEAD^{tree}", "-m", "one commit").trim();
    git(mate, "push", "-q", "--force", "origin", `${orphan}:main`);
    tip = orphan;
  });
  assert.deepEqual([gap.outcome, gap.ok, head(bare, "main"), await audited(dir)], ["gap", false, tip, from]);
  assertTidy(dir);
});

test("UPKEEP-01: every address a remote pushes to is shown before it is turned on, and another one needs a new consent", async () => {
  const { dir, bare } = await place(false);
  const second = `${bare}-mirror`;
  git(dir, "clone", "-q", "--bare", bare, second);
  git(dir, "remote", "set-url", "--add", "--push", "origin", bare);
  assert.equal((await cli(dir, "--on", "main", "--yes")).code, 0);
  git(dir, "remote", "set-url", "--add", "--push", "origin", second);
  assert.match((await upkeep(dir)).reason!, /address of origin has changed/);
  assert.ok((await cli(dir, "--on", "main")).err.includes(`(${bare}, ${second})`));
});
