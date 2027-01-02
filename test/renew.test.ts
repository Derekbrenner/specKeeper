/**
 * `speckeeper renew` (RENEW-01 to RENEW-06): stale citations are renewed when
 * the code still does what the rule says. Answers are recorded; no model is
 * ever called.
 */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addRequirements } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { loadEvidence } from "../src/evidence/index.ts";
import { REPLAY_VARIABLE, openModel } from "../src/model/index.ts";
import { RENEW_MODEL, renewCitations } from "../src/pipeline/renew.ts";
import type { RenewReport } from "../src/pipeline/renew.ts";
import type { Project } from "../src/project/index.ts";
import { addRequirement, loadRequirements, markImplemented } from "../src/requirements/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { commitAll, folder, readText, repository, run } from "./temp.ts";

const LASER = "combat.weapons#LASER-01";
const CANNON = "combat.weapons#CANNON-01";
const SPEC = "specs/combat/weapons.md";
const CODE = "src/combat/laser.js";
const LASER_CODE = ["export const LASER_DAMAGE = 10;", "", "export function hit(target) {", "  target.health -= LASER_DAMAGE;", "}", ""].join("\n");
const CANNON_CODE = ["export function reload(gun) {", "  gun.shots = 6;", "}", ""].join("\n");
const RENAMED = LASER_CODE.replaceAll("LASER_DAMAGE", "DAMAGE_PER_HIT");

/** Confirmed LASER-01 and observed CANNON-01, both citing committed code. */
async function cited(config = ""): Promise<{ dir: string; project: Project }> {
  const dir = repository({ [CODE]: LASER_CODE, "src/combat/cannon.js": CANNON_CODE, ".speckeeper/project.toml": `schema = 1\nid = "game"\n${config}`, ".gitignore": ".speckeeper/local/\n" });
  const project = await resolveProject(dir);
  assert.equal((await addRequirement(project, { document: "combat.weapons", prefix: "LASER", text: "A laser hit deals 10 damage.", examples: ["A target with 30 health has 20 after one hit."], paths: ["src/combat/**"] }, { yes: true })).ok, true);
  assert.equal((await markImplemented(project, { address: LASER, code: [{ path: CODE, lines: [4, 4], quote: "target.health -= LASER_DAMAGE;" }] }, { yes: true })).ok, true);
  const observed = await addRequirements(project, { document: "combat.weapons", basis: "code", requirements: [{ prefix: "CANNON", text: "Reloading gives a cannon 6 shots.", examples: ["An empty cannon has 6 shots after a reload."], code: [{ path: "src/combat/cannon.js", lines: [2, 2], quote: "gun.shots = 6;" }] }] }, { acting: { via: "agent", tool: "test" }, allowDirty: true });
  assert.equal(observed.ok, true);
  commitAll(dir);
  return { dir, project };
}

const edit = (dir: string, path: string, text: string): void => writeFileSync(join(dir, path), text);
const holds = (address: string, path: string, line: number, quote: string): object => ({ address, verdict: "holds", evidence: [{ path, lines: [line, line], quote }], reason: "A name was changed." });
const env = (answers: readonly object[]): NodeJS.ProcessEnv => {
  const dir = folder({ "answer.json": JSON.stringify({ answers }) });
  return { ...process.env, [REPLAY_VARIABLE]: join(dir, "answer.json") };
};
const renew = (project: Project, answers: readonly object[], more: object = {}): Promise<RenewReport> => renewCitations(project, { yes: true, env: env(answers), ...more });
const result = (report: RenewReport, address: string) => report.results.find((r) => r.address === address);
const statusOf = async (project: Project, address: string) => (await loadRequirements(project)).requirements.find((r) => r.address === address)!.status;
const entry = async (project: Project, id: string) => {
  const file = (await loadEvidence(project.projectRoot)).get("combat.weapons")!;
  assert.ok(file.ok);
  return file.file.rules[id]!;
};

test("RENEW-01: with nothing stale no run starts, and only stale rules are looked at", async () => {
  const { dir, project } = await cited();
  const runs = (await listRuns(project)).runs.length;
  // A replay file that does not exist: reading it would fail.
  const quiet = await renewCitations(project, { yes: true, env: { ...process.env, [REPLAY_VARIABLE]: join(dir, "none.json") } });
  assert.deepEqual([quiet.outcome, quiet.ok, quiet.runId, (await listRuns(project)).runs.length], ["nothing-stale", true, null, runs]);
  // A line added above only moves the quote.
  edit(dir, CODE, `// Lasers.\n${LASER_CODE}`);
  assert.equal((await renewCitations(project, { offline: true })).outcome, "nothing-stale");

  edit(dir, CODE, RENAMED);
  const offline = await renewCitations(project, { offline: true });
  assert.deepEqual(offline.plan?.rules, [LASER]);
  await assert.rejects(renewCitations(project, { rules: [CANNON], offline: true }), /is not stale/);
  await assert.rejects(renewCitations(project, { rules: ["combat.weapons#NONE-01"], offline: true }), /no rule in force/);
});

test("RENEW-01: a disputed rule is left to the person", async () => {
  const { dir, project } = await cited();
  edit(dir, SPEC, readText(dir, SPEC).replace("[LASER-01] A laser", "[LASER-01] {disputed} A laser"));
  edit(dir, CODE, RENAMED);
  assert.equal((await renewCitations(project, { offline: true })).outcome, "nothing-stale");
  await assert.rejects(renewCitations(project, { rules: [LASER], offline: true }), /is disputed/);
});

test("RENEW-02, RENEW-03: a rename is renewed for a confirmed and an observed rule, and only the evidence changes", async () => {
  const { dir, project } = await cited();
  edit(dir, CODE, RENAMED);
  edit(dir, "src/combat/cannon.js", CANNON_CODE.replaceAll("gun", "cannon"));
  commitAll(dir);
  const spec = readText(dir, SPEC);
  const before = await entry(project, "CANNON-01");
  assert.deepEqual([await statusOf(project, LASER), await statusOf(project, CANNON)], ["stale", "stale"]);

  const report = await renew(project, [holds(LASER, CODE, 4, "target.health -= DAMAGE_PER_HIT;"), holds(CANNON, "src/combat/cannon.js", 2, "cannon.shots = 6;")]);
  assert.deepEqual([report.outcome, report.ok, report.results.map((r) => r.result)], ["renewed", true, ["renewed", "renewed"]]);
  assert.deepEqual([await statusOf(project, LASER), await statusOf(project, CANNON)], ["implemented", "implemented"]);
  assert.equal(readText(dir, SPEC), spec);
  assert.deepEqual(report.filesWritten, [".speckeeper/evidence/combat.weapons.json"]);
  const after = await entry(project, "CANNON-01");
  assert.deepEqual({ ...after, sources: null, commit: null }, { ...before, sources: null, commit: null });
  assert.deepEqual(after.sources, [{ path: "src/combat/cannon.js", lines: [2, 2], quote: "cannon.shots = 6;" }]);
  const laser = await entry(project, "LASER-01");
  assert.deepEqual([laser.implemented?.by, laser.implemented?.tool], ["sync", "renew"]);
});

test("RENEW-03: an answer that quotes a line that is not there is dropped and the rule stays stale", async () => {
  const { dir, project } = await cited();
  edit(dir, CODE, RENAMED);
  const before = readText(dir, ".speckeeper/evidence/combat.weapons.json");
  for (const [bad, why] of [
    [holds(LASER, CODE, 4, "target.health -= OTHER;"), /quote is not in/],
    [holds(LASER, "src/combat/cannon.js", 2, "gun.shots = 6;"), /was not read/],
    [{ ...holds(LASER, CODE, 4, ""), evidence: [] }, /cites no code/],
  ] as const) {
    const report = await renew(project, [bad]);
    assert.equal(result(report, LASER)?.result, "rejected");
    assert.match(result(report, LASER)!.reason, why);
  }
  assert.equal(readText(dir, ".speckeeper/evidence/combat.weapons.json"), before);
  assert.equal(await statusOf(project, LASER), "stale");
});

test("RENEW-03: a citation that still holds is kept beside the renewed one", async () => {
  const { dir, project } = await cited();
  const first = { path: CODE, lines: [1, 1] as [number, number], quote: "export const LASER_DAMAGE = 10;" };
  assert.equal((await markImplemented(project, { address: LASER, code: [first, { path: CODE, lines: [4, 4], quote: "target.health -= LASER_DAMAGE;" }] })).ok, true);
  edit(dir, CODE, `// Lasers.\n${LASER_CODE.replace("target.health -=", "target.hp -=")}`);
  assert.equal(result(await renew(project, [holds(LASER, CODE, 5, "target.hp -= LASER_DAMAGE;")]), LASER)?.result, "renewed");
  assert.deepEqual((await entry(project, "LASER-01")).sources, [{ ...first, lines: [2, 2] }, { path: CODE, lines: [5, 5], quote: "target.hp -= LASER_DAMAGE;" }]);
});

test("RENEW-04: a rule the code no longer follows, or that was not answered, stays stale with the reason", async () => {
  const { dir, project } = await cited();
  edit(dir, CODE, LASER_CODE.replace("-= LASER_DAMAGE", "-= 12"));
  edit(dir, "src/combat/cannon.js", CANNON_CODE.replaceAll("gun", "cannon"));
  const spec = readText(dir, SPEC);
  const report = await renew(project, [{ address: LASER, verdict: "no-longer", evidence: [], reason: "A hit now deals 12 damage." }]);
  assert.deepEqual([result(report, LASER)?.result, result(report, LASER)?.reason], ["no-longer", "A hit now deals 12 damage."]);
  assert.deepEqual([result(report, CANNON)?.result, result(report, CANNON)?.reason], ["not-looked-at", "the model gave no answer for it"]);
  assert.deepEqual([await statusOf(project, LASER), await statusOf(project, CANNON)], ["stale", "stale"]);
  assert.equal(readText(dir, SPEC), spec);
});

test("RENEW-02: when the cited file is gone, the other code its document covers is sent", async () => {
  const { dir, project } = await cited();
  rmSync(join(dir, CODE));
  // Renamed on the way: code that moved unchanged is repaired without a model (CITE-02).
  edit(dir, "src/combat/beam.js", RENAMED);
  commitAll(dir);
  const report = await renew(project, [holds(LASER, "src/combat/beam.js", 4, "target.health -= DAMAGE_PER_HIT;")]);
  assert.equal(result(report, LASER)?.result, "renewed");
  assert.equal(await statusOf(project, LASER), "implemented");
});

test("RENEW-05: the model is sonnet whatever the project names, unless the run names another", async () => {
  const { dir, project } = await cited('[model]\nname = "opus"\n');
  edit(dir, CODE, RENAMED);
  assert.equal(RENEW_MODEL, "sonnet");
  assert.equal(openModel(project, { offline: true }).model, "opus");
  assert.equal((await renewCitations(project, { offline: true })).model, "sonnet");
  assert.equal((await renewCitations(project, { offline: true, model: "opus" })).model, "opus");
});

test("RENEW-06: the preview comes first, nothing goes out without consent, and the run is recorded", async () => {
  const { dir, project } = await cited();
  edit(dir, CODE, RENAMED);
  const offline = await run(dir, "renew", "--offline");
  assert.equal(offline.code, 0);
  assert.match(offline.out, /Nothing was sent to a model[\s\S]*combat\.weapons#LASER-01/);
  assert.match(offline.err, /1 stale rule in 1 request[\s\S]*src\/combat\/laser\.js/);

  const asked: string[] = [];
  const declined = await renewCitations(project, { env: env([]) }, { approve: async ({ preview }) => (asked.push(...preview.items.map((i) => i.path)), false) });
  assert.deepEqual([declined.outcome, declined.usage, asked.includes(CODE)], ["declined", null, true]);

  const dry = await renew(project, [holds(LASER, CODE, 4, "target.health -= DAMAGE_PER_HIT;")], { dryRun: true });
  assert.deepEqual([dry.outcome, result(dry, LASER)?.result, dry.filesWritten, await statusOf(project, LASER)], ["dry-run", "renewed", [], "stale"]);
  const record = (await listRuns(project)).runs.find((r) => r.id === dry.runId)!;
  assert.deepEqual([record.command, record.outcome, record.usage !== null], ["renew", "succeeded", true]);
});

test("RENEW-06: an excluded file is not read, and its rule is reported as not looked at", async () => {
  const { dir } = await cited();
  edit(dir, "src/combat/more.js", "export const RANGE = 5;\n");
  const before = await resolveProject(dir);
  assert.equal((await markImplemented(before, { address: LASER, code: [{ path: CODE, lines: [4, 4], quote: "target.health -= LASER_DAMAGE;" }, { path: "src/combat/more.js", lines: [1, 1], quote: "RANGE = 5" }] })).ok, true);
  edit(dir, ".speckeeper/project.toml", 'schema = 1\nid = "game"\nexclude = ["src/combat/more.js"]\n');
  edit(dir, CODE, RENAMED);
  const report = await renewCitations(await resolveProject(dir), { yes: true, env: env([]) });
  assert.deepEqual([report.outcome, report.preview?.items.length, report.usage], ["not-analyzed", 0, null]);
  assert.match(result(report, LASER)!.reason, /more\.js cannot be read: project\.toml excludes it/);
});

test("a rule reworded while the model was asked keeps its evidence", async () => {
  const { dir, project } = await cited();
  edit(dir, CODE, RENAMED);
  const before = readText(dir, ".speckeeper/evidence/combat.weapons.json");
  const report = await renewCitations(project, { env: env([holds(LASER, CODE, 4, "target.health -= DAMAGE_PER_HIT;")]) }, {
    approve: async () => {
      edit(dir, SPEC, readText(dir, SPEC).replace("deals 10 damage", "deals 12 damage"));
      return true;
    },
  });
  assert.match(result(report, LASER)!.reason, /changed while the model was asked/);
  assert.equal(readText(dir, ".speckeeper/evidence/combat.weapons.json"), before);
});
