/**
 * Planning: what a change to the spec leaves on the work list (PLAN-01 to
 * PLAN-06), and marking rules implemented without a citation (MARK-01 to
 * MARK-03). Through the CLI, the functions behind it, `adopt`, the MCP
 * server over stdio and the workspace's routes. In temporary directories;
 * no model is called.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { addRequirements, adoptEdits, writeDocument } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import type { RequirementsReport } from "../src/cli/requirements.ts";
import { loadEvidence } from "../src/evidence/index.ts";
import type { Project } from "../src/project/index.ts";
import { addRequirement, loadRequirements, markImplemented, markUncited, removeRequirement, rewordRequirement } from "../src/requirements/index.ts";
import type { MarkUncitedReport, RemoveReport, RewordReport } from "../src/requirements/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { API } from "../src/server/shared/api.ts";
import { MarkUncitedResponseSchema, RequirementsResponseSchema } from "../src/server/shared/model.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { testApp } from "./server/helpers.ts";
import { commitAll, readText, repository, run } from "./temp.ts";

type Obj = Record<string, any>;

const LASER_CODE = ["export const LASER_DAMAGE = 10;", "", "export function hit(target) {", "  target.health -= LASER_DAMAGE;", "}", ""].join("\n");
const SHIELD_CODE = ["export const RECHARGE_SECONDS = 5;", "", "export function recharge(shield, idle) {", "  if (idle >= RECHARGE_SECONDS) shield.value = shield.max;", "}", ""].join("\n");
const SPEC = "specs/combat/weapons.md";
const LASER = "combat.weapons#LASER-01";
const SHIELD = "combat.weapons#SHIELD-01";
const OLD = "A laser hit deals 10 damage.";
const NEW = "A laser hit deals 12 damage.";
const LASER_AT = { path: "src/combat/laser.js", lines: [4, 4] as [number, number], quote: "target.health -= LASER_DAMAGE;" };
const SHIELD_AT = { path: "src/combat/shield.js", lines: [3, 5] as [number, number], quote: "if (idle >= RECHARGE_SECONDS) shield.value = shield.max;" };

/** A project with two confirmed rules that cite code, LASER-01 and SHIELD-01, and one that cites none, EXPORT-01. Committed. */
async function planned(): Promise<{ dir: string; project: Project }> {
  const dir = repository({ "src/combat/laser.js": LASER_CODE, "src/combat/shield.js": SHIELD_CODE, ".speckeeper/project.toml": 'schema = 1\nid = "game"\n', ".gitignore": ".speckeeper/local/\n" });
  const project = await resolveProject(dir);
  const add = async (prefix: string, text: string, example: string): Promise<void> => assert.equal((await addRequirement(project, { document: "combat.weapons", prefix, text, examples: [example], tags: { feature: "combat" } }, { yes: true })).ok, true);
  await add("LASER", OLD, "A target with 30 health has 20 after one hit.");
  await add("SHIELD", "Shields recharge after 5 seconds.", "Idle for 5 seconds, a shield is full again.");
  await add("EXPORT", "A replay can be exported as JSON.", "The export of a two-tick fight has two entries.");
  assert.equal((await markImplemented(project, { address: LASER, code: [LASER_AT] }, { yes: true })).ok, true);
  assert.equal((await markImplemented(project, { address: SHIELD, code: [SHIELD_AT] }, { yes: true })).ok, true);
  commitAll(dir);
  return { dir, project };
}

const cli = async <T>(dir: string, ...argv: string[]): Promise<T> => JSON.parse((await run(dir, ...argv, "--json")).out) as T;
const listed = (dir: string, ...flags: string[]): Promise<RequirementsReport> => cli<RequirementsReport>(dir, "requirements", ...flags);
const find = async (project: Project, address: string) => (await loadRequirements(project)).requirements.find((r) => r.address === address) ?? null;
const edit = (dir: string, path: string, change: (text: string) => string): void => writeFileSync(join(dir, path), change(readText(dir, path)));
const evidenceOf = async (project: Project) => {
  const file = (await loadEvidence(project.projectRoot)).get("combat.weapons")!;
  assert.equal(file.ok, true);
  return (file as Extract<typeof file, { ok: true }>).file;
};

// ---------------------------------------------------------------------------
// PLAN-01, PLAN-05: reword at a person's request
// ---------------------------------------------------------------------------

test("PLAN-01: reword puts the new wording in the rule's place as confirmed and unimplemented, with the wording before and the code it cited", async () => {
  const { dir, project } = await planned();
  const report = await cli<RewordReport>(dir, "reword", LASER, "--text", NEW, "--example", "A target with 30 health has 18 after one hit.", "--note", "balance pass");
  assert.deepEqual([report.ok, report.replacement, report.status], [true, { address: "combat.weapons#LASER-02", text: NEW }, "unimplemented"]);
  assert.deepEqual(report.replaced, { address: LASER, text: OLD, code: [LASER_AT] });

  // DOC-03: the old rule is in History, superseded, and the new one is confirmed under the next ID.
  const spec = readText(dir, SPEC);
  assert.ok(spec.includes(`- [LASER-02] ${NEW}\n`));
  assert.ok(spec.includes(`- [LASER-01] {superseded LASER-02} ${OLD}\n`));

  const now = (await find(project, "combat.weapons#LASER-02"))!;
  assert.deepEqual([now.label, now.status, now.change, now.code, now.tags], ["confirmed", "unimplemented", "changed", [], { feature: ["combat"] }]);
  assert.deepEqual([now.replaces!.address, now.replaces!.text, now.replaces!.code.map((c) => [c.path, c.lines, c.state])], [LASER, OLD, [["src/combat/laser.js", [4, 4], "found"]]]);
  const { runs } = await listRuns(project);
  assert.deepEqual([runs[0]!.command, runs[0]!.args.slice(0, 3)], ["reword", [LASER, "--text", NEW]]);
});

test("PLAN-01: reword is refused for the same wording, an archived rule and an unknown one, and a rule reworded twice still shows the code there is", async () => {
  const { dir, project } = await planned();
  const before = readText(dir, SPEC);
  assert.match((await rewordRequirement(project, { address: LASER, text: OLD }, { yes: true })).message!, /already reads so/);
  assert.match((await rewordRequirement(project, { address: "combat.weapons#NOPE-01", text: NEW }, { yes: true })).message!, /no rule \[NOPE-01\]/);
  assert.equal(readText(dir, SPEC), before);

  assert.equal((await rewordRequirement(project, { address: LASER, text: NEW }, { yes: true })).ok, true);
  assert.match((await rewordRequirement(project, { address: LASER, text: "Other." }, { yes: true })).message!, /archived/);
  const again = await rewordRequirement(project, { address: "combat.weapons#LASER-02", text: "A laser hit deals 15 damage." }, { yes: true });
  assert.deepEqual([again.ok, again.replacement?.address, again.replaced?.text, again.replaced?.code], [true, "combat.weapons#LASER-03", OLD, [LASER_AT]]);
  const now = (await find(project, "combat.weapons#LASER-03"))!;
  assert.deepEqual([now.change, now.replaces!.address, now.replaces!.text], ["changed", LASER, OLD]);
});

test("PLAN-01: an observed rule reworded on request becomes a confirmed, unimplemented rule that keeps what the code was read for", async () => {
  const { project } = await planned();
  assert.equal((await writeDocument(project, { id: "combat.mines", kind: "behavior", title: "Mines", paths: ["src/combat/**"], intent: "Mines." }, { yes: true })).ok, true);
  const added = await addRequirements(project, { document: "combat.mines", basis: "code", requirements: [{ prefix: "RECHARGE", text: "A shield is full again after 5 idle seconds.", examples: ["Idle 5 s: full."], code: [SHIELD_AT] }] }, { yes: true });
  assert.equal(added.written, 1);
  const report = await rewordRequirement(project, { address: "combat.mines#RECHARGE-01", text: "A shield is full again after 8 idle seconds." }, { yes: true });
  assert.equal(report.ok, true, report.message ?? "");
  const now = (await find(project, "combat.mines#RECHARGE-02"))!;
  assert.deepEqual([now.label, now.status, now.change, now.replaces!.code.length], ["confirmed", "unimplemented", "changed", 1]);
});

test("PLAN-05: citing the code for a changed rule's new wording takes it off the work list, and the wording before stays in History", async () => {
  const { dir, project } = await planned();
  assert.equal((await rewordRequirement(project, { address: LASER, text: NEW }, { yes: true })).ok, true);
  assert.deepEqual((await listed(dir, "--status", "unimplemented")).requirements.map((r) => [r.address, r.change]), [["combat.weapons#EXPORT-01", "new"], ["combat.weapons#LASER-02", "changed"]]);

  edit(dir, "src/combat/laser.js", (t) => t.replace("LASER_DAMAGE = 10", "LASER_DAMAGE = 12"));
  const cited = await markImplemented(project, { address: "combat.weapons#LASER-02", code: [{ path: "src/combat/laser.js", lines: [1, 1], quote: "export const LASER_DAMAGE = 12;" }] }, { yes: true });
  assert.deepEqual([cited.ok, cited.status], [true, "implemented"]);

  const after = await listed(dir, "--status", "unimplemented");
  assert.deepEqual(after.requirements.map((r) => r.address), ["combat.weapons#EXPORT-01"]);
  const now = (await find(project, "combat.weapons#LASER-02"))!;
  assert.deepEqual([now.status, now.change], ["implemented", null]);
  assert.ok(readText(dir, SPEC).includes(`- [LASER-01] {superseded LASER-02} ${OLD}\n`), "the wording before is in History");
  assert.equal(now.replaces!.text, OLD, "and with the rule's evidence");
});

// ---------------------------------------------------------------------------
// PLAN-02: every route of rewording
// ---------------------------------------------------------------------------

test("PLAN-02: a confirmed rule reworded in the spec file is unimplemented at once, and adopt keeps its old wording and citations as what it replaced", async () => {
  const { dir, project } = await planned();
  edit(dir, SPEC, (t) => t.replace(OLD, NEW));

  // Before anything is run: the citation was recorded for other words, so it does not count.
  const raw = (await find(project, LASER))!;
  assert.deepEqual([raw.status, raw.change, raw.code, raw.replaces!.text, raw.replaces!.code.map((c) => c.path)], ["unimplemented", "changed", [], null, ["src/combat/laser.js"]]);
  assert.match((await run(dir, "context", "laser")).out, /LASER-01[\s\S]*?Status: not implemented/);

  const report = await adoptEdits(project, {}, { acting: { via: "agent", tool: "mcp.adopt_edits", client: "test-agent 1" } });
  assert.deepEqual([report.ok, report.rules.reworded, report.worklist], [true, [LASER], { changed: [LASER], toRemove: [] }]);
  const entry = (await evidenceOf(project)).rules["LASER-01"]!;
  assert.deepEqual([entry.sources, entry.implemented, entry.replaces!.id, entry.replaces!.text, entry.replaces!.sources], [[], undefined, "LASER-01", OLD, [LASER_AT]]);
  const adopted = (await find(project, LASER))!;
  assert.deepEqual([adopted.status, adopted.change, adopted.replaces!.text, adopted.replaces!.address], ["unimplemented", "changed", OLD, LASER]);
  assert.match((await run(dir, "adopt")).out, /Nothing changed outside a run/);
});

test("PLAN-02: check --fix on a reworded confirmed rule leaves it unimplemented too, and an observed rule reworded and left observed keeps its citations", async () => {
  const { dir, project } = await planned();
  edit(dir, SPEC, (t) => t.replace(OLD, NEW));
  assert.equal((await run(dir, "check", "--fix")).code, 0);
  const fixed = (await find(project, LASER))!;
  assert.deepEqual([fixed.status, fixed.change, fixed.replaces!.code.length], ["unimplemented", "changed", 1]);

  // A description of the code in other words still describes the code (PLAN-06).
  assert.equal((await writeDocument(project, { id: "combat.mines", kind: "behavior", title: "Mines", paths: ["src/combat/**"], intent: "Mines." }, { yes: true })).ok, true);
  assert.equal((await addRequirements(project, { document: "combat.mines", basis: "code", requirements: [{ prefix: "RECHARGE", text: "A shield is full again after 5 idle seconds.", examples: ["Idle 5 s: full."], code: [SHIELD_AT] }] }, { yes: true })).written, 1);
  edit(dir, "specs/combat/mines.md", (t) => t.replace("A shield is full again after 5 idle seconds.", "After 5 idle seconds a shield is full."));
  assert.equal((await adoptEdits(project, {}, {})).worklist.changed.length, 0);
  const observed = (await find(project, "combat.mines#RECHARGE-01"))!;
  assert.deepEqual([observed.label, observed.status, observed.change], ["observed", "implemented", null]);
});

// ---------------------------------------------------------------------------
// PLAN-03: removed rules whose code is still there
// ---------------------------------------------------------------------------

test("PLAN-03: a removed rule whose cited code is still there is listed as code to remove until the quotes are gone", async () => {
  const { dir, project } = await planned();
  const report = await cli<RemoveReport>(dir, "remove", SHIELD, "--note", "recharge is cut from the game");
  assert.deepEqual([report.ok, report.outcome, report.codeToRemove], [true, "removed", [SHIELD_AT]]);
  assert.ok(readText(dir, SPEC).includes("- [SHIELD-01] {retired} Shields recharge after 5 seconds.\n"));

  const model = await loadRequirements(project, { filter: { status: ["unimplemented"] } });
  assert.deepEqual(model.requirements.map((r) => r.address), ["combat.weapons#EXPORT-01"]);
  assert.deepEqual(model.toRemove.map((r) => [r.address, r.text, r.tags, r.code.map((c) => [c.path, c.lines, c.state]), r.removed.note]), [[SHIELD, "Shields recharge after 5 seconds.", { feature: ["combat"] }, [["src/combat/shield.js", [3, 5], "found"]], "recharge is cut from the game"]]);
  // It follows the filters a rule would: its tags and words, and no label or other status.
  assert.equal((await loadRequirements(project, { filter: { tags: [{ key: "feature", values: ["ui"], none: false }] } })).toRemove.length, 0);
  assert.equal((await loadRequirements(project, { filter: { status: ["implemented"] } })).toRemove.length, 0);
  assert.equal((await loadRequirements(project, { filter: { text: "recharge" } })).toRemove.length, 1);

  // The code is taken out: nothing is left to remove.
  edit(dir, "src/combat/shield.js", () => "export const nothing = 0;\n");
  assert.deepEqual((await loadRequirements(project)).toRemove, []);
});

test("PLAN-03: the person can dismiss code to remove; a rule that cited nothing, or whose code is gone already, is not listed", async () => {
  const { dir, project } = await planned();
  assert.equal((await removeRequirement(project, { address: SHIELD }, { yes: true })).ok, true);
  assert.equal((await loadRequirements(project)).toRemove.length, 1);
  const dismissed = await cli<RemoveReport>(dir, "remove", SHIELD, "--dismiss");
  assert.deepEqual([dismissed.ok, dismissed.outcome], [true, "dismissed"]);
  assert.deepEqual((await loadRequirements(project)).toRemove, []);
  assert.equal((await evidenceOf(project)).removed, undefined);
  assert.match((await run(dir, "remove", SHIELD, "--dismiss")).out, /not listed as code to remove/);

  const none = await removeRequirement(project, { address: "combat.weapons#EXPORT-01" }, { yes: true });
  assert.deepEqual([none.ok, none.codeToRemove], [true, []]);
  edit(dir, "src/combat/laser.js", () => "export const nothing = 0;\n");
  assert.deepEqual([(await removeRequirement(project, { address: LASER }, { yes: true })).ok, (await loadRequirements(project)).toRemove], [true, []]);
});

test("PLAN-03: a confirmed rule deleted from the spec file and adopted is listed as code to remove, and its ID is not given out again", async () => {
  const { dir, project } = await planned();
  edit(dir, SPEC, (t) => t.replace("- [SHIELD-01] Shields recharge after 5 seconds.\n", "").replace("- [SHIELD-01] Idle for 5 seconds, a shield is full again.\n", ""));
  const report = await adoptEdits(project, {}, { acting: { via: "agent", tool: "mcp.adopt_edits", client: "test-agent 1" } });
  assert.deepEqual([report.rules.removed, report.worklist.toRemove], [[SHIELD], [SHIELD]]);
  const { toRemove } = await loadRequirements(project);
  assert.deepEqual(toRemove.map((r) => [r.address, r.text, r.code.map((c) => c.state), r.removed.via, r.removed.tool]), [[SHIELD, "Shields recharge after 5 seconds.", ["found"], "agent", "mcp.adopt_edits"]]);
  const next = await addRequirement(project, { document: "combat.weapons", prefix: "SHIELD", text: "Shields absorb damage before health.", examples: ["5 shield, 10 damage: health drops by 5."] }, { yes: true });
  assert.equal(next.address, "combat.weapons#SHIELD-02");
});

// ---------------------------------------------------------------------------
// PLAN-04: the list tells new, changed and to remove apart
// ---------------------------------------------------------------------------

test("PLAN-04: the list of requirements not implemented yet tells apart new, changed and to remove, in text and as JSON", async () => {
  const { dir, project } = await planned();
  assert.equal((await rewordRequirement(project, { address: LASER, text: NEW }, { yes: true })).ok, true);
  assert.equal((await removeRequirement(project, { address: SHIELD }, { yes: true })).ok, true);

  const text = (await run(dir, "requirements", "--status", "unimplemented")).out;
  assert.match(text, /Not implemented yet: 1 new, 1 changed, 1 to remove\./);
  assert.match(text, /- combat\.weapons#LASER-02 \[confirmed; not implemented, changed\] A laser hit deals 12 damage\.\n(?: {4}.*\n)*? {4}Was combat\.weapons#LASER-01: A laser hit deals 10 damage\.\n {4}Implemented today, for the wording before: src\/combat\/laser\.js:4-4\n/);
  assert.match(text, /- combat\.weapons#EXPORT-01 \[confirmed; not implemented, new\] /);
  assert.match(text, /To remove: these rules were removed and the code they cited is still there\.\n- combat\.weapons#SHIELD-01 \[removed \d{4}-\d\d-\d\d\] Shields recharge after 5 seconds\.\n(?: {4}.*\n)*? {4}Code to remove: src\/combat\/shield\.js:3-5\n/);

  const json = await listed(dir, "--status", "unimplemented");
  assert.deepEqual(json.requirements.map((r) => [r.address, r.change, r.replaces?.text ?? null]), [["combat.weapons#EXPORT-01", "new", null], ["combat.weapons#LASER-02", "changed", OLD]]);
  assert.deepEqual(json.toRemove.map((r) => [r.address, r.code[0]!.path, r.code[0]!.lines]), [[SHIELD, "src/combat/shield.js", [3, 5]]]);
  // Counts are of rules in force: a removed rule is in none.
  assert.equal(json.counts.total, 2);
});

// ---------------------------------------------------------------------------
// PLAN-06: documenting adds nothing
// ---------------------------------------------------------------------------

test("PLAN-06: rules recorded from code with their citations add nothing to the list of requirements not implemented yet", async () => {
  const { project } = await planned();
  const before = (await loadRequirements(project, { filter: { status: ["unimplemented"] } })).requirements.map((r) => r.address);
  assert.equal((await writeDocument(project, { id: "combat.shields", kind: "behavior", title: "Shields", paths: ["src/combat/shield.js"], intent: "Shields." }, { yes: true })).ok, true);
  const added = await addRequirements(
    project,
    {
      document: "combat.shields",
      basis: "code",
      requirements: [
        { prefix: "IDLE", text: "A shield recharges once it has been idle long enough.", examples: ["Idle 5 s: full."], code: [SHIELD_AT] },
        { prefix: "FULL", text: "A recharged shield is at its maximum.", examples: ["Max 50: 50."], code: [{ path: "src/combat/shield.js", lines: [4, 4], quote: "shield.value = shield.max" }] },
      ],
    },
    { yes: true },
  );
  assert.equal(added.written, 2);
  const after = await loadRequirements(project, { filter: { status: ["unimplemented"] } });
  assert.deepEqual([after.requirements.map((r) => r.address), after.toRemove], [before, []]);
  assert.deepEqual((await loadRequirements(project, { filter: { document: ["combat.shields"] } })).requirements.map((r) => [r.label, r.status, r.change]), [["observed", "implemented", null], ["observed", "implemented", null]]);
});

// ---------------------------------------------------------------------------
// MARK-01 to MARK-03: implemented without a citation
// ---------------------------------------------------------------------------

test("MARK-01: one rule, a whole document and everything a filter keeps are marked implemented without a citation, and not implemented again the same way", async () => {
  const { dir, project } = await planned();
  await addRequirement(project, { document: "combat.mines", prefix: "MINE", text: "A mine arms after 2 seconds.", examples: ["Stepped on at 1 s: nothing."], tags: { feature: "mines" } }, { yes: true });
  await addRequirement(project, { document: "combat.mines", prefix: "MINE", text: "A mine explodes once.", examples: ["A second step does nothing."], tags: { feature: "mines" } }, { yes: true });

  // One rule.
  const one = await cli<MarkUncitedReport>(dir, "implement", "combat.weapons#EXPORT-01", "--mark", "--note", "built before the spec");
  assert.deepEqual([one.ok, one.outcome, one.changed, one.skipped], [true, "marked", ["combat.weapons#EXPORT-01"], []]);
  // A whole document: the rules that cite code are left alone.
  const doc = await markUncited(project, { implemented: true, targets: ["combat.weapons"] }, {}, { yes: true });
  assert.deepEqual([doc.ok, doc.changed, doc.skipped.map((s) => s.address)], [false, [], [LASER, SHIELD, "combat.weapons#EXPORT-01"]]);
  // Everything a filter keeps, in one run.
  const runs = (await listRuns(project)).runs.length;
  const byTag = await cli<MarkUncitedReport>(dir, "implement", "--mark", "--tag", "feature=mines");
  assert.deepEqual([byTag.ok, byTag.changed], [true, ["combat.mines#MINE-01", "combat.mines#MINE-02"]]);
  assert.equal((await listRuns(project)).runs.length, runs + 1);
  assert.deepEqual((await loadRequirements(project)).counts.status, { implemented: 5 });

  // And back, the same way. A rule that cites code keeps its citation.
  const back = await cli<MarkUncitedReport>(dir, "implement", "--unmark", "--all");
  assert.deepEqual([back.ok, back.outcome, back.changed, back.skipped.map((s) => s.address)], [true, "unmarked", ["combat.mines#MINE-01", "combat.mines#MINE-02", "combat.weapons#EXPORT-01"], [LASER, SHIELD]]);
  assert.deepEqual((await loadRequirements(project)).counts.status, { implemented: 2, unimplemented: 3 });

  // Nothing is marked by a call that names nothing.
  assert.equal((await run(dir, "implement", "--mark")).code, 2);
  assert.match((await markUncited(project, { implemented: true, targets: ["combat.nope"] }, {}, { yes: true })).message!, /no document with rules in force has the ID combat\.nope/);
});

test("MARK-02: a rule marked without a citation reads implemented, no code cited, with who marked it and when, and is never stale", async () => {
  const { dir, project } = await planned();
  const at = new Date("2026-05-06T07:08:09Z");
  assert.equal((await markUncited(project, { implemented: true, targets: ["combat.weapons#EXPORT-01"] }, {}, { yes: true, now: () => at, acting: { via: "agent", tool: "mcp.mark_implemented", client: "test-agent 1" } })).ok, true);
  const marked = (await find(project, "combat.weapons#EXPORT-01"))!;
  assert.deepEqual([marked.status, marked.marked, marked.change, marked.code, marked.implemented], ["implemented", true, null, [], { commit: null, by: "agent", tool: "mcp.mark_implemented", time: "2026-05-06T07:08:09.000Z", client: "test-agent 1" }]);
  assert.deepEqual(marked.notes, ["no code is cited: marked implemented by an agent (mcp.mark_implemented) on 2026-05-06"]);
  assert.match((await run(dir, "requirements", "--document", "combat.weapons")).out, /EXPORT-01 \[confirmed; implemented, no code cited\] .*\n(?: {4}.*\n)*? {4}No code cited: marked implemented by an agent \(mcp\.mark_implemented, test-agent 1\) on 2026-05-06\n/);

  // Nothing is compared with the code: deleting all of it changes nothing for this rule.
  edit(dir, "src/combat/laser.js", () => "");
  edit(dir, "src/combat/shield.js", () => "");
  const after = await loadRequirements(project);
  assert.deepEqual(after.requirements.map((r) => [r.ruleId, r.status]), [["LASER-01", "stale"], ["SHIELD-01", "stale"], ["EXPORT-01", "implemented"]]);
});

test("MARK-03: citing code replaces the mark, and rewording a marked rule puts it back on the work list as changed", async () => {
  const { dir, project } = await planned();
  const EXPORT = "combat.weapons#EXPORT-01";
  assert.equal((await markUncited(project, { implemented: true, targets: [EXPORT] }, {}, { yes: true })).ok, true);

  // Reworded in the file: not implemented at once, and adopt records it.
  edit(dir, SPEC, (t) => t.replace("A replay can be exported as JSON.", "A replay can be exported as JSON or CSV."));
  assert.deepEqual([(await find(project, EXPORT))!.status, (await find(project, EXPORT))!.change], ["unimplemented", "changed"]);
  assert.deepEqual((await adoptEdits(project, {}, {})).worklist.changed, [EXPORT]);
  const changed = (await find(project, EXPORT))!;
  assert.deepEqual([changed.status, changed.marked, changed.change, changed.replaces!.text, changed.replaces!.code], ["unimplemented", false, "changed", "A replay can be exported as JSON.", []]);

  // Marked again, then reworded by command: the same.
  assert.equal((await markUncited(project, { implemented: true, targets: [EXPORT] }, {}, { yes: true })).ok, true);
  assert.equal((await rewordRequirement(project, { address: EXPORT, text: "A replay can be exported as JSON, CSV or XML." }, { yes: true })).ok, true);
  const second = (await find(project, "combat.weapons#EXPORT-02"))!;
  assert.deepEqual([second.status, second.change, second.replaces!.address], ["unimplemented", "changed", EXPORT]);

  // A citation takes the mark's place, and from then on the code is compared.
  assert.equal((await markUncited(project, { implemented: true, targets: ["combat.weapons#EXPORT-02"] }, {}, { yes: true })).ok, true);
  const cited = await markImplemented(project, { address: "combat.weapons#EXPORT-02", code: [LASER_AT] }, { yes: true });
  assert.equal(cited.ok, true, cited.message ?? "");
  const now = (await find(project, "combat.weapons#EXPORT-02"))!;
  assert.deepEqual([now.status, now.marked, now.code.length, now.implemented!.tool], ["implemented", false, 1, "implement"]);
  edit(dir, "src/combat/laser.js", () => "");
  assert.equal((await find(project, "combat.weapons#EXPORT-02"))!.status, "stale");
});

// ---------------------------------------------------------------------------
// The same through the MCP server and the workspace
// ---------------------------------------------------------------------------

test("PLAN-04, MARK-01: over stdio list_requirements tells new, changed and to remove apart, and mark_implemented marks without a citation and back", async (t) => {
  const { dir, project } = await planned();
  assert.equal((await rewordRequirement(project, { address: LASER, text: NEW }, { yes: true })).ok, true);
  assert.equal((await removeRequirement(project, { address: SHIELD }, { yes: true })).ok, true);
  commitAll(dir);
  const child = spawn(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "mcp"], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => void child.kill("SIGKILL"));
  child.stderr.resume();
  const waiting = new Map<number, (message: Obj) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as Obj;
    waiting.get(message["id"])?.(message);
  });
  let next = 1;
  const request = (method: string, params: Obj): Promise<Obj> => {
    const id = next++;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no answer to ${method} within 20 s`)), 20_000);
      waiting.set(id, (m) => (clearTimeout(timer), done(m)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  const call = async (name: string, args: Obj = {}): Promise<{ isError: boolean; data: Obj }> => {
    const { result, error } = await request("tools/call", { name, arguments: args });
    assert.equal(error, undefined, JSON.stringify(error));
    return { isError: result.isError, data: result.structuredContent };
  };
  await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test-agent", version: "1" } });

  const todo = (await call("list_requirements")).data;
  assert.deepEqual(todo["requirements"].map((r: Obj) => [r.address, r.change, r.was ?? null]), [
    ["combat.weapons#EXPORT-01", "new", null],
    ["combat.weapons#LASER-02", "changed", { address: LASER, text: OLD, implemented_today_by: ["src/combat/laser.js:4-4"] }],
  ]);
  assert.deepEqual(todo["to_remove"].map((r: Obj) => [r.address, r.change, r.text, r.code_to_remove]), [[SHIELD, "remove", "Shields recharge after 5 seconds.", ["src/combat/shield.js:3-5"]]]);

  // No tool rewords or removes a rule in force (MCP-04).
  const tools = ((await request("tools/list", {}))["result"].tools as Obj[]).map((x) => x["name"] as string);
  assert.deepEqual(tools.filter((n) => /reword|remove_requirement|dismiss/.test(n)), []);

  const marked = await call("mark_implemented", { uncited: "mark", all: true, tags: { feature: ["combat"] } });
  assert.deepEqual([marked.isError, marked.data["outcome"], marked.data["changed"]], [false, "marked", ["combat.weapons#EXPORT-01", "combat.weapons#LASER-02"]]);
  assert.deepEqual((await call("list_requirements")).data["requirements"], []);
  const one = (await call("list_requirements", { status: ["any"], query: "EXPORT" })).data["requirements"][0];
  assert.deepEqual([one.status, one.marked_without_citation.by, one.marked_without_citation.tool], ["implemented", "agent", "mcp.mark_implemented"]);
  const back = await call("mark_implemented", { uncited: "unmark", address: "combat.weapons#EXPORT-01" });
  assert.deepEqual([back.isError, back.data["outcome"], back.data["changed"]], [false, "unmarked", ["combat.weapons#EXPORT-01"]]);
  assert.equal((await call("mark_implemented", { uncited: "mark", address: "combat.weapons#EXPORT-01", code: [{ path: "src/combat/laser.js", start_line: 1, end_line: 1, quote: "x" }] })).isError, true);
  assert.equal((await call("mark_implemented", { uncited: "mark" })).isError, true);
  const { runs } = await listRuns(project);
  assert.deepEqual([runs[0]!.command, runs[0]!.args], ["mcp.mark_implemented", ["combat.weapons#EXPORT-01", "--unmark"]]);
});

test("PLAN-04, MARK-01: the workspace's list carries change, the wording before and code to remove, and marks what its filter shows", async () => {
  const { dir, project } = await planned();
  assert.equal((await rewordRequirement(project, { address: LASER, text: NEW }, { yes: true })).ok, true);
  assert.equal((await removeRequirement(project, { address: SHIELD }, { yes: true })).ok, true);
  const app = testApp(dir);
  const list = async (query = "") => RequirementsResponseSchema.parse((await app.get(`${API.requirements}${query}`)).body).model;

  const todo = await list("?status=unimplemented");
  assert.deepEqual(todo.requirements.map((r) => [r.address, r.change, r.replaces?.text ?? null, r.marked]), [["combat.weapons#EXPORT-01", "new", null, false], ["combat.weapons#LASER-02", "changed", OLD, false]]);
  assert.deepEqual(todo.toRemove.map((r) => r.address), [SHIELD]);

  const res = await app.post(API.markUncited, { implemented: true, all: true, filter: { status: ["unimplemented"], tag: ["feature=combat"] } });
  const marked = MarkUncitedResponseSchema.parse(res.body);
  assert.deepEqual([res.status, marked.ok, marked.outcome, marked.changed], [200, true, "marked", ["combat.weapons#EXPORT-01", "combat.weapons#LASER-02"]]);
  assert.deepEqual((await list("?status=unimplemented")).requirements, []);
  assert.deepEqual((await list()).requirements.map((r) => [r.ruleId, r.status, r.marked]), [["EXPORT-01", "implemented", true], ["LASER-02", "implemented", true]]);

  const one = MarkUncitedResponseSchema.parse((await app.post(API.markUncited, { implemented: false, targets: ["combat.weapons#EXPORT-01"] })).body);
  assert.deepEqual([one.ok, one.outcome, one.changed], [true, "unmarked", ["combat.weapons#EXPORT-01"]]);
  assert.equal((await find(project, "combat.weapons#EXPORT-01"))!.status, "unimplemented");
});
