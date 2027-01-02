/**
 * Citations that repair themselves when code only moved (CITE-01 to CITE-03),
 * and the change that removed a quote that is gone (CITE-04). In temporary
 * repositories; no model is ever called.
 */
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { adoptEdits, recordDomain } from "../src/authoring/index.ts";
import type { CheckReport } from "../src/cli/check.ts";
import { resolveProject } from "../src/cli/project.ts";
import { loadEvidence } from "../src/evidence/index.ts";
import { TOOLS } from "../src/mcp/index.ts";
import type { JsonObject } from "../src/mcp/protocol.ts";
import { renewCitations } from "../src/pipeline/renew.ts";
import type { Project } from "../src/project/index.ts";
import { addRequirement, loadRequirement, markImplemented, repairCitations } from "../src/requirements/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { acquireLock } from "../src/write/index.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const LASER = "combat.weapons#LASER-01";
const HEAT = "combat.weapons#HEAT-01";
const CODE = "src/combat/weapons.ts";
const QUOTE = "return shots >= OVERHEAT_SHOTS;";
const CHECK = ["export function overheated(shots) {", `  ${QUOTE}`, "}", ""].join("\n");
const WEAPONS = `export const OVERHEAT_SHOTS = 5;\n\n${CHECK}`;
const HEAT_CODE = "export const COOLING = 2;\n";
const SPEC = "specs/combat/weapons.md";
const FORTY = "// A line above.\n".repeat(40);

/** LASER-01 cites lines 3-4 of committed code; HEAT-01 is not cited yet. */
async function start(more: Record<string, string> = {}, config = ""): Promise<{ dir: string; project: Project }> {
  const dir = repository({ [CODE]: WEAPONS, "src/combat/heat.ts": HEAT_CODE, ".speckeeper/project.toml": `schema = 1\nid = "game"\n${config}`, ".gitignore": ".speckeeper/local/\nbuild/\n", ...more });
  const project = await resolveProject(dir);
  for (const [prefix, text] of [["LASER", "A laser overheats after five shots."], ["HEAT", "A gun cools by 2 a tick."]] as const) {
    assert.equal((await addRequirement(project, { document: "combat.weapons", prefix, text, examples: ["As it says."], paths: ["src/combat/**"] }, { yes: true })).ok, true);
  }
  assert.equal((await markImplemented(project, { address: LASER, code: [{ path: CODE, lines: [3, 4], quote: QUOTE }] }, { yes: true })).ok, true);
  commitAll(dir);
  return { dir, project };
}
const entry = async (project: Project, id = "LASER-01") => {
  const file = (await loadEvidence(project.projectRoot)).get("combat.weapons")!;
  assert.ok(file.ok);
  return file.file.rules[id]!;
};
const places = (list: readonly { address: string; from: string; to: string }[]) => list.map((r) => [r.address, r.from, r.to]);
const call = async (dir: string, name: string, input: JsonObject): Promise<any> => {
  const tool = TOOLS.find((t) => t.name === name)!;
  return tool.call(tool.input.parse(input) as never, { launch: { cwd: dir, only: true }, client: null } as never);
};

test("CITE-01: a quote that moved in its file gets the lines it is at now, and nothing but evidence is written", async () => {
  const { dir, project } = await start();
  const runs = (await listRuns(project)).runs.length;
  assert.deepEqual(await repairCitations(project), { repaired: [], ambiguous: [], repairNote: null, filesWritten: [] });
  assert.equal((await listRuns(project)).runs.length, runs, "with nothing to repair there is no run");

  put(dir, { [CODE]: FORTY + WEAPONS });
  assert.match((await loadRequirement(project, LASER))!.notes.join(), /now at lines 44-44/);
  const before = tree(dir);
  assert.deepEqual(places((await repairCitations(project, { dryRun: true })).repaired), [[LASER, `${CODE}:3-4`, `${CODE}:43-44`]]);
  assert.deepEqual(tree(dir), before);

  const report = await repairCitations(project);
  // Both cited lines moved together, so both are cited still.
  assert.deepEqual(places(report.repaired), [[LASER, `${CODE}:3-4`, `${CODE}:43-44`]]);
  assert.deepEqual(report.filesWritten, [".speckeeper/evidence/combat.weapons.json"]);
  const detail = (await loadRequirement(project, LASER))!;
  assert.deepEqual([detail.status, detail.notes, detail.code[0]!.state, detail.commit], ["implemented", [], "found", "unknown"]);
  assert.equal(detail.implemented?.tool, "implement", "who cited it stays");
  assert.equal(readText(dir, SPEC), before[SPEC]);
  const [last] = (await listRuns(project)).runs;
  assert.deepEqual([last!.command, last!.args, last!.outcome], ["repair", [LASER], "succeeded"]);

  // The line before the quote was edited: only the quote's own line is cited. Committed code is recorded at its commit.
  put(dir, { [CODE]: `// One.\n${readText(dir, CODE).replace("function overheated(shots)", "function tooHot(shots)")}` });
  const head = commitAll(dir);
  assert.deepEqual(places((await repairCitations(project)).repaired), [[LASER, `${CODE}:43-44`, `${CODE}:45-45`]]);
  assert.equal((await entry(project)).commit, head);
});

test("CITE-02: a quote that went to one changed file is cited there; in several it stays stale with the files named", async () => {
  for (const committed of [true, false]) {
    const { dir, project } = await start();
    put(dir, { [CODE]: "export const OVERHEAT_SHOTS = 5;\n", "src/combat/overheat.ts": `// Heat.\n${CHECK}` });
    if (committed) commitAll(dir);
    assert.equal((await loadRequirement(project, LASER))!.status, "stale");
    const report = await repairCitations(project);
    assert.deepEqual(places(report.repaired), [[LASER, `${CODE}:3-4`, "src/combat/overheat.ts:2-3"]], committed ? "committed" : "untracked");
    assert.equal((await loadRequirement(project, LASER))!.status, "implemented");
  }

  const { dir, project } = await start({ "src/combat/old.ts": CHECK });
  // A file that held it all along and did not change is no place it moved to; a renamed file is.
  git(dir, "mv", CODE, "src/combat/guns.ts");
  assert.deepEqual(places((await repairCitations(project, { dryRun: true })).repaired), [[LASER, `${CODE}:3-4`, "src/combat/guns.ts:3-4"]]);
  put(dir, { "src/combat/legacy.ts": CHECK });
  const before = tree(dir);
  const several = await repairCitations(project);
  assert.deepEqual([several.repaired, several.ambiguous], [[], [{ address: LASER, from: `${CODE}:3-4`, files: ["src/combat/guns.ts", "src/combat/legacy.ts"] }]]);
  assert.deepEqual(tree(dir), before);
  assert.equal((await loadRequirement(project, LASER))!.status, "stale");
});

test("CITE-02: excluded and ignored files, specs and SpecKeeper's own state are no place code moved to, and an unknown commit counts from HEAD", async () => {
  const { dir, project } = await start({}, 'exclude = ["secret/**"]\n');
  put(dir, { [CODE]: "export const OVERHEAT_SHOTS = 5;\n", "secret/heat.ts": CHECK, "build/heat.ts": CHECK, [SPEC]: `${readText(dir, SPEC)}\n## Notes\n\n${QUOTE}\n` });
  assert.deepEqual(await repairCitations(project), { repaired: [], ambiguous: [], repairNote: null, filesWritten: [] });

  // Cited while it was uncommitted: no commit is recorded.
  put(dir, { [CODE]: `// New.\n${WEAPONS}` });
  assert.equal((await markImplemented(project, { address: LASER, code: [{ path: CODE, lines: [5, 5], quote: QUOTE }] })).ok, true);
  assert.equal((await entry(project)).commit, "unknown");
  commitAll(dir);
  rmSync(join(dir, CODE));
  put(dir, { "src/combat/overheat.ts": CHECK });
  assert.deepEqual(places((await repairCitations(project)).repaired), [[LASER, `${CODE}:5-5`, "src/combat/overheat.ts:2-2"]]);
});

test("CITE-01, CITE-02: code the domain model cites is repaired like a rule's", async () => {
  const { dir, project } = await start();
  const cite = (line: number, quote: string) => [{ path: CODE, lines: [line, line] as [number, number], quote }];
  const recorded = await recordDomain(project, { concepts: [{ slug: "laser", kind: "entity", state: { heat: ["cool", "hot"] }, sources: cite(1, "OVERHEAT_SHOTS = 5;") }], transitions: [{ slug: "overheat", concept: "laser", axis: "heat", from: "cool", to: "hot", sources: cite(4, QUOTE) }] }, { yes: true });
  assert.equal(recorded.ok, true, recorded.message ?? "");
  commitAll(dir);
  put(dir, { [CODE]: "// Top.\nexport const OVERHEAT_SHOTS = 5;\n", "src/combat/overheat.ts": CHECK });
  const id = recorded.document!;
  const spec = readText(dir, recorded.path!);
  const report = await repairCitations(project);
  assert.deepEqual(places(report.repaired), [
    [LASER, `${CODE}:3-4`, "src/combat/overheat.ts:1-2"],
    [`${id} concept laser`, `${CODE}:1-1`, `${CODE}:2-2`],
    [`${id} transition overheat`, `${CODE}:4-4`, "src/combat/overheat.ts:2-2"],
  ]);
  assert.equal(readText(dir, recorded.path!), spec);
  assert.deepEqual((await repairCitations(project)).repaired, []);
});

test("CITE-03: citing code, adopting edits, renewing and check --fix repair citations and list them", async () => {
  const moved = [{ address: LASER, from: `${CODE}:3-4`, to: `${CODE}:43-44` }];
  const shift = (dir: string): void => put(dir, { [CODE]: FORTY + WEAPONS });
  const heat = { address: HEAT, code: [{ path: "src/combat/heat.ts", lines: [1, 1] as [number, number], quote: "COOLING = 2;" }] };

  const marking = await start();
  shift(marking.dir);
  const spec = readText(marking.dir, SPEC);
  const dry = await markImplemented(marking.project, heat, { dryRun: true });
  assert.deepEqual([dry.repaired, (await entry(marking.project)).sources[0]!.lines], [moved, [3, 4]]);
  const marked = await call(marking.dir, "mark_implemented", { address: HEAT, code: [{ path: "src/combat/heat.ts", start_line: 1, end_line: 1, quote: "COOLING = 2;" }] });
  assert.deepEqual([marked.ok, marked.repaired], [true, moved]);
  assert.equal(readText(marking.dir, SPEC), spec);
  const refused = await markImplemented(marking.project, { ...heat, address: "combat.weapons#NONE-01" });
  assert.deepEqual([refused.ok, refused.repaired], [false, []]);

  const adopting = await start();
  shift(adopting.dir);
  assert.deepEqual((await adoptEdits(adopting.project)).repaired, [], "nothing was adopted");
  put(adopting.dir, { [SPEC]: readText(adopting.dir, SPEC).replace("cools by 2 a tick", "cools by 2 every tick") });
  const adopted = await call(adopting.dir, "adopt_edits", {});
  assert.deepEqual([adopted.ok, adopted.rules.reworded, adopted.repaired], [true, [HEAT], moved]);

  const renewing = await start();
  put(renewing.dir, { [CODE]: "export const OVERHEAT_SHOTS = 5;\n", "src/combat/overheat.ts": CHECK });
  const went = [{ address: LASER, from: `${CODE}:3-4`, to: "src/combat/overheat.ts:1-2" }];
  const planned = await renewCitations(renewing.project, { offline: true, dryRun: true });
  assert.deepEqual([planned.outcome, planned.repaired, planned.filesWritten], ["nothing-stale", went, []]);
  const renewed = await renewCitations(renewing.project, { offline: true, rules: ["LASER-01"] });
  assert.deepEqual([renewed.outcome, renewed.repaired, renewed.filesWritten], ["nothing-stale", went, [".speckeeper/evidence/combat.weapons.json"]]);

  const fixing = await start();
  shift(fixing.dir);
  assert.match((await run(fixing.dir, "check", "--fix", "--dry-run")).out, /would be repaired, because the code only moved:\n  combat\.weapons#LASER-01: src\/combat\/weapons\.ts:3-4 -> src\/combat\/weapons\.ts:43-44/);
  const fixed = JSON.parse((await run(fixing.dir, "check", "--fix", "--json")).out) as CheckReport;
  assert.deepEqual([fixed.ok, fixed.repaired, fixed.fix!.filesWritten], [true, moved, []]);
  assert.equal("repaired" in JSON.parse((await run(fixing.dir, "check", "--json")).out), false);
});

test("CITE-03: a repair that cannot be made is a note and does not fail what it rides on", async () => {
  const { dir, project } = await start();
  put(dir, { [CODE]: FORTY + WEAPONS });
  const lock = acquireLock(project, "another");
  try {
    const renewal = await renewCitations(project, { offline: true });
    assert.deepEqual([renewal.ok, renewal.repaired], [true, []]);
    assert.match(renewal.repairNote!, /citations were not repaired: another writing command is running/);
  } finally {
    lock.release();
  }
  // Without Git a write has to be confirmed, and there is no history to look a lost quote up in.
  const plain = folder({ [CODE]: WEAPONS, ".speckeeper/project.toml": 'schema = 1\nid = "game"\n' });
  const bare = await resolveProject(plain);
  await addRequirement(bare, { document: "combat.weapons", prefix: "LASER", text: "A laser overheats.", examples: ["So."] }, { yes: true });
  await markImplemented(bare, { address: LASER, code: [{ path: CODE, lines: [4, 4], quote: QUOTE }] }, { yes: true });
  put(plain, { [CODE]: `\n${WEAPONS}` });
  const declined = await repairCitations(bare);
  assert.deepEqual(declined.repaired, []);
  assert.match(declined.repairNote!, /needs --yes/);
  assert.deepEqual(places((await repairCitations(bare, { yes: true })).repaired), [[LASER, `${CODE}:4-4`, `${CODE}:5-5`]]);
  put(plain, { [CODE]: "" });
  assert.match((await loadRequirement(bare, LASER))!.lost[0]!.note!, /not in a Git repository/);
});

test("CITE-04: the full view of a rule with a stale citation shows the change that removed the quote", async () => {
  const { dir, project } = await start();
  const cited = (await entry(project)).commit;
  assert.deepEqual((await loadRequirement(project, LASER))!.lost, []);
  // An edit elsewhere in the file is not part of it.
  put(dir, { [CODE]: `// Top.\n${WEAPONS.replace(">=", ">")}// End.\n` });
  const shown = { cited: `${CODE}:3-4`, change: { commit: cited, line: 4, removed: [`  ${QUOTE}`], added: ["  return shots > OVERHEAT_SHOTS;"], cut: false }, note: null };
  assert.deepEqual((await loadRequirement(project, LASER))!.lost, [shown]);
  assert.deepEqual((await call(dir, "get_requirement", { address: "LASER-01" })).requirement.lost, [shown]);
  const { out } = await run(dir, "requirements", LASER);
  assert.match(out, /^- combat\.weapons#LASER-01 \[confirmed; citation stale\]/m);
  assert.match(out, /removed the quote cited at src\/combat\/weapons\.ts:3-4:\n {6}- {2}return shots >= OVERHEAT_SHOTS;\n {6}\+ {2}return shots > OVERHEAT_SHOTS;/);
  assert.doesNotMatch(out, /Top|End/);
  assert.equal((await run(dir, "requirements", LASER, "--status", "stale")).code, 2);
  assert.equal((await run(dir, "requirements", "combat.weapons#NONE-01")).code, 1);

  // A long change is shown around the quote, and a file that is gone is said to be.
  put(dir, { [CODE]: FORTY + WEAPONS });
  commitAll(dir);
  await repairCitations(project);
  rmSync(join(dir, CODE));
  const [gone] = (await loadRequirement(project, LASER))!.lost;
  assert.deepEqual([gone!.change!.cut, gone!.change!.removed.length, gone!.change!.removed.includes(`  ${QUOTE}`), gone!.note], [true, 20, true, `${CODE} is gone`]);

  // Cited before it was committed: there is no commit to compare with, and that is said.
  put(dir, { [CODE]: `// Uncommitted.\n${WEAPONS}` });
  await markImplemented(project, { address: LASER, code: [{ path: CODE, lines: [5, 5], quote: QUOTE }] });
  put(dir, { [CODE]: "" });
  const [unknown] = (await loadRequirement(project, LASER))!.lost;
  assert.equal(unknown!.change, null);
  assert.match(unknown!.note!, /cited before it was committed/);
});
