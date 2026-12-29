/**
 * `speckeeper upkeep`: what an audit writes and the developer's copy of the
 * branch (UPKEEP-06 to UPKEEP-08, UPKEEP-10, RENEW-07). The rest is in
 * upkeep.test.ts.
 */
import assert from "node:assert/strict";
import { appendFileSync, cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recheckTests } from "../src/checks/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { SYNC_STATE_PATH } from "../src/review/index.ts";
import type { ReviewModel } from "../src/review/index.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { runUpkeep } from "../src/upkeep/index.ts";
import type { UpkeepReport } from "../src/upkeep/index.ts";
import { VERIFIED } from "../src/pipeline/sync.ts";
import { FakeClaude } from "./fake-claude.ts";
import { commitAll, folder, git, put, readText, run } from "./temp.ts";
import { ALL_UNCHANGED, CANNON, CODE, EVIDENCE, LASER, SPEC, assertTidy, audited, cannonChanged, checked, cli, delayLaser, edit, emptyTemplate, findings, fixture, head, holds, laserChanged, place, push, recorded, show, slowCannon, theirs, unchanged, upkeep } from "./upkeep-place.ts";

test("UPKEEP-06: an observed rule is rewritten; a confirmed one keeps its text, is disputed on main and waits in the inbox", async () => {
  const { dir, bare, mate } = await place();
  const before = show(bare, "main", SPEC);
  push(mate, "slower", (d) => {
    delayLaser(d);
    slowCannon(5)(d);
  });
  const report = await upkeep(dir, { audit: [findings(laserChanged, cannonChanged(5), unchanged("HIT-01"))] });
  assert.equal(report.outcome, "pushed", report.reason ?? "");
  const spec = show(bare, "main", SPEC);
  const laser = /\[LASER-01\](.*)/.exec(before)![1]!;
  assert.ok(spec.includes(`[LASER-01] {disputed}${laser}`));
  assert.match(spec, /\[AUTOCANNON-01\] \{observed\} An autocannon hit applies its damage 5 ticks/);
  // The developer's main came along, and the dispute with it.
  const status = JSON.parse((await run(dir, "status", "--json")).out) as ReviewModel;
  assert.deepEqual(status.disputes.map((d) => d.address), [LASER]);
});

test("UPKEEP-07: commits that arrive together are one range, by their net change", async () => {
  const { dir, bare, mate } = await place();
  const from = head(bare, "main");
  push(mate, "1", delayLaser);
  push(mate, "2", slowCannon(5));
  push(mate, "3", (d) => put(d, { "README.md": "game\n" }));
  push(mate, "4", (d) => put(d, { "README.md": "the game\n" }));
  const to = push(mate, "5", (d) => void git(d, "apply", "-R", fixture("drift/change.patch")));
  const report = await upkeep(dir, { audit: [findings(cannonChanged(5), unchanged("LASER-01"), unchanged("HIT-01"))] });
  assert.deepEqual([report.outcome, report.range, report.runs.length, report.disputes], ["pushed", { from, to }, 1, []]);
  const record = (await getRun(await resolveProject(dir), report.runs[0]!))!;
  assert.deepEqual(record.commitRange, { from, to });
  // Nothing of the undone change was even sent.
  assert.equal(record.preview!.items.some((i) => i.path === "src/combat/weapons.test.ts"), false);
  assert.ok(record.preview!.items.some((i) => i.path === CODE));
  assert.equal(/^[+-].*LASER-01/m.test(record.diff), false);
});

test("UPKEEP-08: a change that brought its spec along is verified and nothing is pushed; spec-only commits are never audited", async () => {
  const { dir, bare, mate } = await place();
  slowCannon(5)(mate);
  edit(mate, SPEC, "damage three ticks after", "damage 5 ticks after");
  // The rule's test was compared with its new words as well, so not even that is left to write down.
  const compared = await recheckTests(await resolveProject(mate), { targets: [CANNON], yes: true, env: recorded([checked(30, "assert.equal(target.health, 96);")]) });
  assert.equal(compared.results[0]!.result, "still-checks", compared.results[0]!.reason);
  git(mate, "add", "-A");
  git(mate, "commit", "-q", "-m", "slower, and its rule");
  git(mate, "push", "-q", "origin", "main");
  const to = head(mate);
  const report = await upkeep(dir, { audit: [ALL_UNCHANGED] });
  assert.deepEqual([report.outcome, report.reason, report.commit, head(bare, "main"), await audited(dir)], ["verified", VERIFIED, null, to, to]);
  const record = (await getRun(await resolveProject(dir), report.runs[0]!))!;
  assert.deepEqual([record.outcome, record.outcomeReason], ["succeeded", VERIFIED]);

  const spec = push(mate, "words", (d) => edit(d, SPEC, "Resolve weapon fire", "Turn weapon fire"));
  const passed = await upkeep(dir);
  assert.deepEqual([passed.outcome, passed.runs, await audited(dir)], ["nothing-due", [], spec]);
});

test("UPKEEP-08: a rule the commit missed is updated, and upkeep's own commit starts no audit, for anyone", async () => {
  const { dir, bare, mate } = await place();
  assert.equal((await cli(mate, "--on", "main", "--yes")).code, 0);
  push(dir, "slower", slowCannon(5));
  const report = await upkeep(dir, { audit: [findings(cannonChanged(5), unchanged("LASER-01"), unchanged("HIT-01"))] });
  assert.deepEqual([report.outcome, report.files], ["pushed", [EVIDENCE, SPEC]]);
  const tip = head(bare, "main");
  assert.equal((await upkeep(dir)).outcome, "nothing-due");
  assert.equal((await upkeep(mate, { audit: [ALL_UNCHANGED] })).outcome, "verified");
  assert.equal((await upkeep(mate)).outcome, "nothing-due");
  assert.equal(head(bare, "main"), tip);
});

test("UPKEEP-08: a range that could not all be looked at is not called verified", async () => {
  const { dir, mate } = await place();
  push(mate, "beam", (d) => put(d, { "src/render/beam.ts": "export const BEAM = 1;\n" }));
  const report = await upkeep(dir);
  assert.deepEqual([report.outcome, report.notAnalyzed], ["unchanged", [{ what: "src/render/beam.ts", reason: "no document covers it" }]]);
});

test("UPKEEP-10: local main is moved to the audited commit, checked out or not, beside edits to other files", async () => {
  const { dir, bare, mate } = await place();
  put(dir, { "src/combat/weapons.test.ts": readText(dir, "src/combat/weapons.test.ts"), "staged.txt": "staged\n", "loose.txt": "loose\n" });
  git(dir, "add", "staged.txt");
  push(mate, "slower", slowCannon(5));
  const answer = { audit: [findings(cannonChanged(5))] };
  const report = await upkeep(dir, answer);
  assert.equal(report.local?.kind, "moved");
  assert.deepEqual([head(dir), readText(dir, SPEC)], [head(bare, "main"), show(bare, "main", SPEC)]);
  assert.equal(git(dir, "status", "--porcelain"), "A  staged.txt\n?? loose.txt\n");

  git(dir, "switch", "-q", "-c", "feature");
  const before = theirs(dir);
  push(mate, "beam", (d) => put(d, { "src/render/beam.ts": "export const BEAM = 1;\n" }));
  assert.equal((await upkeep(dir)).local?.kind, "moved");
  assert.equal(head(dir, "main"), head(bare, "main"));
  assert.deepEqual(theirs(dir), before);
});

test("UPKEEP-10: local main is left alone when an edit or a commit would be lost, and it says what to run", async () => {
  const { dir, bare, mate } = await place();
  // Even where Git was told to stash by itself.
  git(dir, "config", "merge.autoStash", "true");
  appendFileSync(join(dir, SPEC), "\nMine.\n");
  const at = head(dir);
  const before = theirs(dir);
  push(mate, "slower", slowCannon(5));
  const dirty = await upkeep(dir, { audit: [findings(cannonChanged(5))] });
  assert.deepEqual([dirty.outcome, dirty.local?.kind, head(dir)], ["pushed", "left", at]);
  assert.deepEqual(theirs(dir), before);
  const status = (await cli(dir, "--status")).out;
  assert.match(status, /checked out with edits to files that changed[\s\S]*git pull --rebase/);

  git(dir, "checkout", "-q", "--", SPEC);
  put(dir, { "mine.txt": "mine\n" });
  const mine = commitAll(dir);
  const ahead = await cli(dir);
  assert.match(ahead.out, /has commits that are not on origin\.\n  To catch up: git pull --rebase/);
  assert.equal(head(dir), mine);
  git(dir, "pull", "-q", "--rebase");
  assert.equal((await cli(dir, "--status")).out.includes("left alone"), false);
  assert.equal(head(dir, "main^"), head(bare, "main"));

  // An ignored file the new commit would replace is an edit too.
  git(dir, "push", "-q", "origin", "main");
  put(dir, { ".git/info/exclude": "secret.txt\n", "secret.txt": "local\n" });
  push(mate, "adds it", (d) => put(d, { "secret.txt": "theirs\n" }));
  assert.equal((await upkeep(dir)).local?.kind, "left");
  assert.equal(readText(dir, "secret.txt"), "local\n");
});

test("RENEW-07: citations a refactor made stale are renewed after the audit and pushed without asking", async () => {
  const { dir, bare, mate } = await place();
  push(mate, "rename", (d) => {
    edit(d, CODE, "AUTOCANNON_TRAVEL_TICKS", "CANNON_TICKS");
    edit(d, CODE, "LASER_DAMAGE", "HIT_DAMAGE");
  });
  const spec = show(bare, "main", SPEC);
  const report = await upkeep(dir, { audit: [ALL_UNCHANGED], renew: [[holds(LASER, 16, "target.health -= HIT_DAMAGE;"), holds(CANNON, 21, "world.tick + CANNON_TICKS")]] });
  assert.deepEqual([report.outcome, report.renewed, report.files], ["pushed", [CANNON, LASER], [EVIDENCE]]);
  assert.equal(show(bare, "main", SPEC), spec);
  assert.match(show(bare, "main", EVIDENCE), /world\.tick \+ CANNON_TICKS/);
  assert.equal((await upkeep(dir)).outcome, "nothing-due");
});

test("RENEW-07: a renewal that could not be done stays due by itself, and the next run does it", async () => {
  const { dir, bare, mate } = await place();
  const to = push(mate, "rename", (d) => edit(d, CODE, "AUTOCANNON_TRAVEL_TICKS", "CANNON_TICKS"));
  const failed = await upkeep(dir, { audit: [ALL_UNCHANGED] });
  assert.deepEqual([failed.outcome, failed.due, await audited(dir)], ["unchanged", { commits: 0, renewal: true, rechecks: false }, to]);
  assert.match((await cli(dir, "--status")).out, /Due: stale citations still to renew/);
  const next = await upkeep(dir, { renew: [[holds(CANNON, 21, "world.tick + CANNON_TICKS")]] });
  assert.deepEqual([next.outcome, next.renewed, next.due.renewal], ["pushed", [CANNON], false]);
  assert.match(git(bare, "log", "-1", "--format=%s", "main"), /^Renew citations/);
});

test("RENEW-07: renewal is under the same spend limit as the audit before it", async () => {
  const { dir, bare, mate } = await place();
  push(mate, "rename, and slower", (d) => {
    slowCannon(5)(d);
    edit(d, CODE, "target.health -= LASER_DAMAGE", "target.health -= 1 * LASER_DAMAGE");
  });
  // The audit turns out to cost more than the whole limit.
  const claude = new FakeClaude({ output: findings(cannonChanged(5)), result: { total_cost_usd: 5 } });
  const report = await runUpkeep(await resolveProject(dir), { env: { ...process.env, ...claude.env }, spendLimitUsd: 1 });
  assert.deepEqual([report.outcome, report.spent, report.due, claude.calls.length], ["pushed", { usd: 5, unknown: false }, { commits: 0, renewal: true, rechecks: false }, 1]);
  assert.match(report.notAnalyzed.at(-1)!.reason, /spend limit of \$1\.00 for this run is reached/);
  assert.match(show(bare, "main", SPEC), /damage 5 ticks after/);
});

test("a spend limit from the caller stops the run before it sends, and `speckeeper sync` keeps its own checkpoint", async () => {
  const { dir, mate } = await place();
  assert.equal((await run(dir, "sync")).code, 0);
  const synced = readText(dir, SYNC_STATE_PATH);
  const from = await audited(dir);
  push(mate, "slower", slowCannon(5));
  const paused = await upkeep(dir, { audit: [findings(cannonChanged(5))] }, () => {}, { spendLimitUsd: 0 });
  assert.deepEqual([paused.outcome, paused.ok, paused.due.commits, await audited(dir)], ["paused", false, 1, from]);
  assert.match(paused.reason!, /spend limit of \$0\.00/);
  const record = (await listRuns(await resolveProject(dir), { command: "upkeep" })).runs[0]!;
  assert.deepEqual([record.outcome, record.usage], ["paused", null]);
  const enough = await upkeep(dir, { audit: [findings(cannonChanged(5))] }, () => {}, { spendLimitUsd: 1 });
  assert.equal(enough.outcome, "pushed", enough.reason ?? "");
  assert.equal(readText(dir, SYNC_STATE_PATH), synced);
});

test("two upkeeps of one project do not work at once, and one turned off while it runs pushes nothing", async () => {
  const { dir, bare, mate } = await place();
  const to = push(mate, "slower", slowCannon(5));
  let other: Promise<UpkeepReport> | undefined;
  let off: Promise<unknown> | undefined;
  const report = await upkeep(dir, { audit: [findings(cannonChanged(5))] }, (step) => {
    if (step === "audit") other = upkeep(dir);
    if (step === "renew") off = cli(dir, "--off");
  });
  assert.equal((await other)?.outcome, "busy");
  await off;
  assert.deepEqual([report.outcome, head(bare, "main")], ["cancelled", to]);
  assert.match(report.reason!, /turned off/);
  assertTidy(dir);
});

test("a project in a folder of a larger repository is kept up there, and changes beside it are nobody's business", async () => {
  const base = folder();
  const [dir, bare, mate] = [join(base, "dev"), join(base, "origin.git"), join(base, "mate")];
  cpSync(await emptyTemplate(), join(dir, "game"), { recursive: true, filter: (p) => !/[/\\](\.git|local)$/.test(p) });
  git(dir, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "Dev"], ["user.email", "dev@example.invalid"], ["commit.gpgsign", "false"]] as const) git(dir, "config", key, value);
  commitAll(dir);
  git(base, "clone", "-q", "--bare", dir, bare);
  git(dir, "remote", "add", "origin", bare);
  git(base, "clone", "-q", bare, mate);
  const project = join(dir, "game");
  assert.equal((await cli(project, "--on", "main", "--yes")).code, 0);
  push(mate, "beside", (d) => put(d, { "other/a.ts": "export const A = 1;\n" }));
  assert.equal((await upkeep(project)).outcome, "nothing-due");
  push(mate, "slower", (d) => slowCannon(5)(join(d, "game")));
  const report = await upkeep(project, { audit: [findings(cannonChanged(5))] });
  assert.equal(report.outcome, "pushed", report.reason ?? "");
  assert.deepEqual(git(bare, "show", "--format=", "--name-only", "main").trim().split("\n").sort(), [`game/${EVIDENCE}`, `game/${SPEC}`]);
  assertTidy(dir);
});

test("UPKEEP-10: a sparse checkout stays sparse when it is moved forward", async () => {
  const { dir, bare, mate } = await place();
  git(dir, "sparse-checkout", "set", "src/combat", "specs", ".speckeeper");
  push(mate, "beam", (d) => put(d, { "src/render/beam.ts": "export const BEAM = 1;\n" }));
  assert.equal((await upkeep(dir)).local?.kind, "moved");
  assert.equal(head(dir), head(bare, "main"));
  assert.equal(existsSync(join(dir, "src/render")), false);
  assert.equal(git(dir, "status", "--porcelain"), "");
});

test("a request whose price is not known is not sent under a spend limit", async () => {
  const { dir, mate } = await place();
  push(mate, "model", (d) => {
    const path = ".speckeeper/project.toml";
    const text = readText(d, path);
    put(d, { [path]: /^\[model\]/m.test(text) ? text.replace(/^name = .*$/m, 'name = "some-new-model"') : `${text}\n[model]\nname = "some-new-model"\n` });
    slowCannon(5)(d);
  });
  const claude = new FakeClaude({ output: findings(cannonChanged(5)) });
  const paused = await runUpkeep(await resolveProject(dir), { env: { ...process.env, ...claude.env }, spendLimitUsd: 100 });
  assert.deepEqual([paused.outcome, claude.calls.length], ["paused", 0]);
  assert.match(paused.reason!, /price .* not known/);
});
