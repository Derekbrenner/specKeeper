/**
 * Rule addresses that are easy to get right (ADDR-01 to ADDR-04): a bare ID
 * and a wrong document lead to the only rule in force with that ID, a shared
 * ID is refused with the candidates, and new IDs are unique in the project.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { addRequirements, adoptEdits, checkProject, moveRequirements, recordDecisions, recordDomain } from "../src/authoring/index.ts";
import { fixProject } from "../src/cli/check.ts";
import { resolveProject } from "../src/cli/project.ts";
import { loadSpecSet, parseRuleReference, resolveRule } from "../src/documents/index.ts";
import { TOOLS } from "../src/mcp/index.ts";
import type { JsonObject } from "../src/mcp/protocol.ts";
import { renewCitations } from "../src/pipeline/renew.ts";
import { addRequirement, dismissRemoval, markImplemented, markUncited, removeRequirement, rewordRequirement, tagRules } from "../src/requirements/index.ts";
import { findRequirement } from "../src/requirements/load.ts";
import { confirmRules, rejectRule, resolveDispute } from "../src/review/index.ts";
import { commitAll, put, readText, repository, run } from "./temp.ts";

const STEP = "engine.architecture#STEP-01";
const CODE = { path: "src/step.ts", lines: [1, 1] as [number, number], quote: "tick += 1;" };
const document = (id: string, rules: readonly string[]): string =>
  `---\nschema: 1\nid: ${id}\nkind: behavior\ntitle: ${id}\nstatus: accepted\n---\n\n# ${id}\n\n## Intent\n\nWhat it does.\n\n## Requirements\n\n${rules.map((r) => `- [${r}] The ${r} rule of ${id} holds.\n`).join("")}\n## Examples\n\n${rules.map((r) => `- [${r}] It holds on tick 4.\n`).join("")}`;

/** STEP-01 is in one document, ONT-01 in two; engine.agents has used ONT up to 02. */
async function start() {
  const dir = repository({
    "src/step.ts": "tick += 1;\n",
    ".speckeeper/project.toml": 'schema = 1\nid = "engine"\n',
    ".gitignore": ".speckeeper/local/\n",
    "specs/engine/architecture.md": document("engine.architecture", ["STEP-01"]),
    "specs/engine/simulation.md": document("engine.simulation", ["TICK-01"]),
    "specs/engine/agents.md": document("engine.agents", ["ONT-01", "ONT-02"]),
    "specs/engine/workflow.md": document("engine.workflow", ["ONT-01"]),
  });
  return { dir, project: await resolveProject(dir) };
}
const call = async (dir: string, name: string, input: JsonObject): Promise<any> => {
  const tool = TOOLS.find((t) => t.name === name)!;
  return tool.call(tool.input.parse(input) as never, { launch: { cwd: dir, only: true }, client: null } as never);
};

test("ADDR-01: a bare ID is taken as the only rule in force that has it, and the result names its address", async () => {
  const { dir, project } = await start();
  assert.deepEqual(parseRuleReference("STEP-01"), { documentId: null, localId: "STEP-01" });
  assert.equal(parseRuleReference("engine.architecture"), null);
  const marked = await markImplemented(project, { address: "STEP-01", code: [CODE] }, { yes: true });
  assert.deepEqual([marked.ok, marked.address], [true, STEP], marked.message ?? "");
  assert.match(marked.taken!, /engine\.architecture#STEP-01, the only rule in force with that ID, was taken/);
  assert.match(readText(dir, ".speckeeper/evidence/engine.architecture.json"), /tick \+= 1;/);

  const printed = await run(dir, "implement", "STEP-01", "--code", "src/step.ts:1", "--quote", "tick += 1;", "--yes");
  assert.equal(printed.code, 0);
  assert.match(printed.out, /^engine\.architecture#STEP-01: [\s\S]*Note: STEP-01 was given without its document/);

  const tagged = await tagRules(project, { targets: ["STEP-01", STEP, "engine.simulation"], set: { feature: ["ticks"] } }, { yes: true });
  assert.deepEqual([tagged.ok, tagged.results.map((r) => r.target), tagged.notes.filter((n) => n.includes("was taken")).length], [true, [STEP, "engine.simulation"], 1]);
  const uncited = await markUncited(project, { implemented: true, targets: ["TICK-01"] }, {}, { yes: true });
  assert.deepEqual([uncited.changed, uncited.taken.length], [["engine.simulation#TICK-01"], 1]);

  const added = await addRequirements(project, { document: "engine.simulation", basis: "request", requirements: [{ prefix: "TICK", text: "A tick lasts 50 ms.", examples: ["Ten ticks last 500 ms."], refines: "STEP-01" }] }, { yes: true });
  assert.equal(added.ok, true);
  assert.match(added.notes.join("\n"), /refines: .*engine\.architecture#STEP-01/);
  assert.match(readText(dir, "specs/engine/simulation.md"), /refines: .*engine\.architecture#STEP-01/);
  const decided = await recordDecisions(project, { decisions: [{ title: "Tick", choice: "Fixed", why: "Replays", depends_on: "Physics", change_in: "src/step.ts", rules: ["STEP-01"] }] }, { yes: true });
  assert.match(decided.results[0]!.message!, /engine\.architecture#STEP-01/);
  assert.match(readText(dir, decided.path!), /\*\*Rules:\*\* engine\.architecture#STEP-01/);
  const modelled = await recordDomain(project, { concepts: [{ slug: "tick", kind: "value", invariants: ["STEP-01"] }], transitions: [{ slug: "advance", concept: "tick", rules: ["TICK-01"] }] }, { yes: true });
  assert.equal(modelled.ok, true, modelled.message ?? "");
  assert.equal(modelled.notes.filter((n) => n.includes("was taken")).length, 2);
  assert.match(readText(dir, modelled.path!), /engine\.architecture#STEP-01[\s\S]*engine\.simulation#TICK-01/);
});

test("ADDR-01: reword, remove, dismiss and move take a bare ID", async () => {
  const { project } = await start();
  await markImplemented(project, { address: STEP, code: [CODE] }, { yes: true });
  const moved = await moveRequirements(project, { addresses: ["TICK-01"], to: "engine.workflow" }, { yes: true });
  assert.deepEqual(moved.moved, [{ from: "engine.simulation#TICK-01", to: "engine.workflow#TICK-01" }]);
  assert.match(moved.notes.join("\n"), /was taken/);
  const removed = await removeRequirement(project, { address: "STEP-01" }, { yes: true });
  assert.deepEqual([removed.ok, removed.address, removed.codeToRemove.length], [true, STEP, 1]);
  const dismissed = await dismissRemoval(project, { address: "STEP-01" }, { yes: true });
  assert.deepEqual([dismissed.outcome, dismissed.address], ["dismissed", STEP]);
  assert.match((await dismissRemoval(project, { address: "STEP-01" }, { yes: true })).message!, /STEP-01 is not listed as code to remove/);
  const reworded = await rewordRequirement(project, { address: "TICK-01", text: "A tick lasts 20 ms.", examples: ["Five ticks last 100 ms."] }, { yes: true });
  assert.deepEqual([reworded.ok, reworded.address], [true, "engine.workflow#TICK-01"], reworded.message ?? "");
  // An archived rule is not in force, so its bare ID names nothing; its address still leads to it.
  assert.match((await markImplemented(project, { address: "STEP-01", code: [CODE] })).message!, /no rule in force has the ID STEP-01/);
  assert.match((await markImplemented(project, { address: STEP, code: [CODE] })).message!, /archived/);
});

test("ADDR-02: an address whose document has no such rule is taken as the only rule with that ID, and the result says so", async () => {
  const { dir, project } = await start();
  const marked = await call(dir, "mark_implemented", { address: "engine.simulation#STEP-01", code: [{ path: "src/step.ts", start_line: 1, end_line: 1, quote: "tick += 1;" }] });
  assert.deepEqual([marked.ok, marked.address], [true, STEP]);
  assert.equal(marked.taken, "no rule [STEP-01] in engine.simulation: engine.architecture#STEP-01, the only rule in force with that ID, was taken");
  const shown = await call(dir, "get_requirement", { address: "engine.simulation#STEP-01" });
  assert.deepEqual([shown.requirement.address, shown.requirement.status], [STEP, "implemented"]);
  assert.match(shown.taken, /was taken$/);
  // A document that does not exist has no such rule either; the address as it is says nothing extra.
  assert.match((await call(dir, "get_requirement", { address: "engine.nowhere#STEP-01" })).taken, /^no document has the ID engine\.nowhere: /);
  assert.ok(!("taken" in (await call(dir, "get_requirement", { address: STEP }))));
  const reworded = await rewordRequirement(project, { address: "engine.simulation#STEP-01", text: "A step is one tick.", examples: ["Step 4 is tick 4."] }, { yes: true });
  assert.deepEqual([reworded.ok, reworded.address], [true, STEP], reworded.message ?? "");
});

test("ADDR-03: an ID that rules in several documents have is refused with the candidates, and nothing is written", async () => {
  const { dir, project } = await start();
  const both = /engine\.agents#ONT-01, engine\.workflow#ONT-01/;
  const set = await loadSpecSet(project);
  for (const given of ["ONT-01", "engine.simulation#ONT-01"]) {
    const found = resolveRule(set, given);
    assert.ok(!found.ok);
    assert.deepEqual([found.reason, found.candidates], ["shared-id", ["engine.agents#ONT-01", "engine.workflow#ONT-01"]]);
    const marked = await markImplemented(project, { address: given, code: [CODE] }, { yes: true });
    assert.equal(marked.ok, false);
    assert.match(marked.message!, both);
  }
  assert.ok(resolveRule(set, "engine.workflow#ONT-01").ok, "with its document it names one rule");
  await assert.rejects(call(dir, "get_requirement", { address: "ONT-01" }), both);
  assert.equal((await findRequirement(project, "ONT-01")).ok, false);
  assert.match((await tagRules(project, { targets: ["ONT-01"], set: { feature: ["x"] } }, { yes: true })).message!, both);
  assert.match((await markUncited(project, { implemented: true, targets: ["ONT-01"] }, {}, { yes: true })).message!, both);
  assert.match((await recordDomain(project, { concepts: [{ slug: "tick", kind: "value", invariants: ["ONT-01"] }] }, { yes: true })).message!, both);
  assert.match((await recordDecisions(project, { questions: [{ title: "Q", question: "Why?", today: "So.", rules: ["ONT-01"] }] }, { yes: true })).message!, both);
  const refining = await addRequirements(project, { document: "engine.simulation", basis: "request", requirements: [{ text: "A tick is short.", examples: ["One."], refines: "ONT-01" }] }, { yes: true });
  assert.match(refining.results[0]!.problems.join(), both);
  assert.match((await moveRequirements(project, { addresses: ["ONT-01"], to: "engine.simulation" }, { yes: true })).message!, both);
});

test("ADDR-04: a new rule is numbered after the highest ID of its prefix in the project, and the check advises once on shared IDs", async () => {
  const { project } = await start();
  const one = await addRequirement(project, { document: "engine.workflow", prefix: "ONT", text: "New one.", examples: ["One."] }, { yes: true });
  assert.equal(one.address, "engine.workflow#ONT-03");
  const more = await addRequirements(project, { document: "engine.simulation", basis: "request", requirements: [{ prefix: "ONT", text: "New two.", examples: ["Two."] }, { prefix: "ONT", text: "New three.", examples: ["Three."] }] }, { yes: true });
  assert.deepEqual(more.results.map((r) => r.address), ["engine.simulation#ONT-04", "engine.simulation#ONT-05"]);
  // Archived counts as used; an ID asked for by name is given as asked.
  await removeRequirement(project, { address: "ONT-05" }, { yes: true });
  assert.equal((await addRequirement(project, { document: "engine.architecture", prefix: "ONT", text: "New four.", examples: ["Four."] }, { yes: true })).address, "engine.architecture#ONT-06");
  assert.equal((await addRequirement(project, { document: "engine.simulation", id: "ONT-02", text: "By name.", examples: ["Five."] }, { yes: true })).address, "engine.simulation#ONT-02");

  const check = await checkProject(project);
  assert.deepEqual(check.diagnostics.filter((d) => d.severity === "error"), []);
  const shared = check.advice.filter((a) => a.code === "shared-rule-id");
  assert.equal(shared.length, 1);
  assert.match(shared[0]!.message, /^2 rule IDs are in force in several documents.*ONT-01 \(engine\.agents, engine\.workflow\); ONT-02 \(engine\.agents, engine\.simulation\)/);
});

test("ADDR-01: every command that takes a rule takes its bare ID, says which address it took, and refuses a shared ID", async () => {
  const { dir, project } = await start();
  put(dir, { "specs/engine/simulation.md": document("engine.simulation", ["TICK-01"]).replace("[TICK-01] The", "[TICK-01] {observed} The").replace("## Examples", "- [GONE-01] {observed} It goes.\n- [OPEN-01] {disputed} It is open.\n\n## Examples").concat("- [OPEN-01] It is open on tick 4.\n- [GONE-01] It goes on tick 4.\n") });
  commitAll(dir);
  const note = (id: string, document: string): RegExp => new RegExp(`Note: ${id} was given without its document: ${document}#${id}, the only rule in force with that ID, was taken`);
  for (const [argv, id, document] of [
    [["confirm", "TICK-01"], "TICK-01", "engine.simulation"],
    [["confirm", "TICK-01", "--text", "A tick is 20 ms."], "TICK-01", "engine.simulation"],
    [["reject", "GONE-01"], "GONE-01", "engine.simulation"],
    [["resolve", "OPEN-01", "--intended", "--text", "It is closed.", "--example", "Closed on tick 4."], "OPEN-01", "engine.simulation"],
    [["reword", "STEP-01", "--text", "A step is one tick.", "--example", "Step 4 is tick 4."], "STEP-01", "engine.architecture"],
    [["remove", "STEP-01"], "STEP-01", "engine.architecture"],
    [["tag", "STEP-01", "feature=ticks"], "STEP-01", "engine.architecture"],
  ] as const) {
    const done = await run(dir, ...argv, "--dry-run");
    assert.equal(done.code, 0, `${argv.join(" ")}: ${done.out}${done.err}`);
    assert.match(done.out, note(id, document), argv.join(" "));
  }
  for (const argv of [["confirm", "ONT-01"], ["reject", "ONT-01"], ["resolve", "ONT-01", "--regression"], ["reword", "ONT-01", "--text", "x"], ["remove", "ONT-01"], ["tag", "ONT-01", "a=b"], ["recheck", "ONT-01", "--dismiss", "no"], ["recheck", "ONT-01", "--offline"]]) {
    const refused = await run(dir, ...argv);
    assert.notEqual(refused.code, 0, argv.join(" "));
    assert.match(refused.out + refused.err, /engine\.agents#ONT-01, engine\.workflow#ONT-01/, argv.join(" "));
  }
  // ADDR-02 for the decisions as well: the wrong document leads to the rule, and the change is made there.
  const confirmed = await confirmRules(project, [{ address: "engine.agents#TICK-01" }], { yes: true });
  assert.deepEqual([confirmed.ok, confirmed.results.map((r) => r.address), confirmed.taken.length], [true, ["engine.simulation#TICK-01"], 1]);
  const rejected = await rejectRule(project, { address: "engine.agents#GONE-01" }, { yes: true });
  assert.deepEqual([rejected.rejected, rejected.address], [true, "engine.simulation#GONE-01"]);
  const resolved = await resolveDispute(project, { address: "OPEN-01", resolution: { kind: "dismiss", reason: "It is fine." } }, { yes: true });
  assert.deepEqual([resolved.resolved, resolved.address], [true, "engine.simulation#OPEN-01"]);
  // A rule that cites a test is looked up by its bare ID; offline nothing is sent.
  put(dir, { "src/step.test.ts": 'test("steps", () => {});\n' });
  await markImplemented(project, { address: STEP, code: [CODE], tests: [{ path: "src/step.test.ts", name: "steps" }] }, { yes: true });
  const offline = await run(dir, "recheck", "STEP-01", "--offline");
  assert.match(offline.out, /engine\.architecture#STEP-01: src\/step\.test\.ts[\s\S]*Note: STEP-01 was given without/);
  // Runs are found by the address the bare ID leads to; an exact address is looked for as given, since old runs name rules that are gone.
  const runs = await run(dir, "runs", "--rule", "TICK-01", "--json");
  const named = await run(dir, "runs", "--rule", "engine.simulation#TICK-01", "--json");
  assert.match(JSON.parse(runs.out).taken, /engine\.simulation#TICK-01, the only rule in force/);
  assert.equal(JSON.parse(runs.out).runs.length > 0, true);
  assert.deepEqual(JSON.parse(runs.out).runs, JSON.parse(named.out).runs);
  assert.equal((await run(dir, "runs", "--rule", "engine.simulation#NONE-09")).out, "No runs.\n");
  assert.match((await run(dir, "runs", "--rule", "ONT-01")).err, /engine\.agents#ONT-01, engine\.workflow#ONT-01/);
  // A stale rule is renewed by its bare ID too, and one rule is shown by it.
  put(dir, { "src/step.ts": "tick += 2;\n" });
  assert.match((await run(dir, "renew", "STEP-01", "--offline")).out, /Stale:\n  engine\.architecture#STEP-01/);
  await assert.rejects(renewCitations(project, { rules: ["ONT-01"], offline: true }), /engine\.agents#ONT-01, engine\.workflow#ONT-01/);
  assert.match((await run(dir, "requirements", "STEP-01")).out, /- engine\.architecture#STEP-01 [\s\S]*Note: STEP-01 was given without/);
});

test("ADDR-04: reword, resolve, check --fix, adopt and several documents in one write number over the whole project", async () => {
  const { dir, project } = await start();
  const reworded = await rewordRequirement(project, { address: "engine.workflow#ONT-01", text: "Reworded.", examples: ["One."] }, { yes: true });
  assert.equal(reworded.replacement?.address, "engine.workflow#ONT-03");
  commitAll(dir);
  // Two bare tags in two documents, fixed in one write: the second sees what the first was given.
  const bare = (path: string): void => put(dir, { [path]: readText(dir, path).replace("\n\n## Examples\n\n", "\n- [ONT] A new one.\n\n## Examples\n\n- [ONT] One.\n") });
  bare("specs/engine/architecture.md");
  bare("specs/engine/simulation.md");
  await fixProject(project, { yes: true });
  assert.match(readText(dir, "specs/engine/architecture.md"), /\[ONT-04\] A new one/);
  assert.match(readText(dir, "specs/engine/simulation.md"), /\[ONT-05\] A new one/);
  bare("specs/engine/agents.md");
  assert.equal((await adoptEdits(project, {}, { yes: true })).ok, true);
  assert.match(readText(dir, "specs/engine/agents.md"), /\[ONT-06\] A new one/);

  put(dir, { "specs/engine/simulation.md": readText(dir, "specs/engine/simulation.md").replace("[ONT-05] A", "[ONT-05] {disputed} A") });
  const settle = { address: "ONT-05", resolution: { kind: "intended", text: "Settled.", example: "So." } } as const;
  assert.equal((await resolveDispute(project, settle, { dryRun: true })).replacement?.address, "engine.simulation#ONT-07");
  assert.equal((await resolveDispute(project, settle, { yes: true })).replacement?.address, "engine.simulation#ONT-07");
});
