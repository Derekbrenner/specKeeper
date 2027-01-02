/**
 * The end of a slice (BUILD-07 to BUILD-09): the citation that completes it
 * asks for its decisions and domain model changes, and the answer is kept
 * with the project. In temporary repositories; no model is ever called.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkProject, recordDomain } from "../src/authoring/index.ts";
import { resolveProject } from "../src/cli/project.ts";
import { TOOLS } from "../src/mcp/index.ts";
import { ANSWERS_PATH, answerSlice, loadPlan, loadPlans, slicesBeside } from "../src/plans/index.ts";
import type { Project } from "../src/project/index.ts";
import { addRequirement, markImplemented } from "../src/requirements/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { LockHeldError, acquireLock } from "../src/write/index.ts";
import { commitAll, git, put, readText, repository, run, tree } from "./temp.ts";

const WEAPONS = "src/combat/weapons.ts";
const HEAT = "src/combat/heat.ts";
const LASER = "combat.weapons#LASER-01";
const OVERHEAT = "combat.weapons#OVERHEAT-01";
const COOL = "combat.weapons#COOL-01";
const PLAN = "plans/2026-12-29-overheat.md";
const NAME = "2026-12-29-overheat";
const SHOTS = { path: WEAPONS, lines: [1, 1] as [number, number], quote: "OVERHEAT_SHOTS = 5;" };
const HOT = { path: WEAPONS, lines: [2, 2] as [number, number], quote: "shots >= OVERHEAT_SHOTS" };
const COOLING = { path: HEAT, lines: [1, 1] as [number, number], quote: "COOLING = 2;" };

const plan = (status: string, slices: string): string => `# Lasers overheat\n\nStatus: ${status}\nWritten: 2026-12-29\n\n## Slices\n${slices}\n`;
const SLICES = `### 1. Heat\n- Rules: ${LASER}, ${OVERHEAT}\n\n### 2. Cooling\n- Rules: ${COOL}\n`;

/** Three rules without code, a domain model that cites weapons.ts and heat.ts, and a plan of two slices. */
async function start(files: Record<string, string> = { [PLAN]: plan("approved", SLICES) }, model = true): Promise<{ dir: string; project: Project }> {
  const dir = repository({
    [WEAPONS]: "export const OVERHEAT_SHOTS = 5;\nexport const hot = (shots: number) => shots >= OVERHEAT_SHOTS;\n",
    [HEAT]: "export const COOLING = 2;\n",
    ".speckeeper/project.toml": 'schema = 1\nid = "game"\n',
    ".gitignore": ".speckeeper/local/\n",
    ...files,
  });
  const project = await resolveProject(dir);
  for (const [prefix, text] of [["LASER", "A laser fires five shots."], ["OVERHEAT", "The sixth shot in a row does not fire."], ["COOL", "Heat falls by 2 a tick."]] as const) {
    assert.equal((await addRequirement(project, { document: "combat.weapons", prefix, text, examples: ["As it says."], paths: ["src/combat/**"] }, { yes: true })).ok, true);
  }
  if (model) {
    const recorded = await recordDomain(
      project,
      {
        concepts: [{ slug: "laser", name: "laser", kind: "entity", state: { heat: ["cool", "hot"] }, sources: [SHOTS] }, { slug: "radiator", name: "radiator", kind: "entity", sources: [COOLING] }],
        actors: [{ slug: "shot", name: "shot" }],
        transitions: [{ slug: "overheat", concept: "laser", axis: "heat", from: "cool", to: "hot", rules: [OVERHEAT], sources: [HOT] }],
      },
      { yes: true },
    );
    assert.equal(recorded.ok, true, recorded.message ?? "");
  }
  commitAll(dir);
  return { dir, project };
}
const cite = async (project: Project, address: string, code: typeof SHOTS) => {
  const report = await markImplemented(project, { address, code: [code] }, { yes: true });
  assert.equal(report.ok, true, report.message ?? "");
  return report;
};
const call = async (dir: string, name: string, input: object): Promise<any> => {
  const tool = TOOLS.find((t) => t.name === name)!;
  return tool.call(tool.input.parse(input) as never, { launch: { cwd: dir, only: true }, client: "tester 1" } as never);
};
const answers = async (project: Project) => (await loadPlan(project, NAME))!.plan.slices.map((s) => (s.answer === null || s.answer === "unanswered" ? s.answer : [s.answer.decisions, s.answer.domain]));
const advice = async (project: Project) => (await checkProject(project)).advice.filter((a) => a.code === "slice-unanswered" || a.code === "plan-built");

test("BUILD-07: citing the last open rule of a slice says that it is fully cited and what is still to be answered", async () => {
  const { dir, project } = await start();
  assert.deepEqual((await cite(project, LASER, SHOTS)).slice_complete, [], "one rule of the slice is still open");
  // A dry run records nothing, so it completes nothing.
  assert.deepEqual((await markImplemented(project, { address: OVERHEAT, code: [HOT] }, { yes: true, dryRun: true })).slice_complete, []);

  const report = await cite(project, OVERHEAT, HOT);
  assert.equal(report.slice_note, null);
  const [slice] = report.slice_complete;
  assert.equal(report.slice_complete.length, 1);
  assert.deepEqual([slice!.plan, slice!.path, slice!.slice, slice!.title, slice!.rules, slice!.open], [NAME, PLAN, 1, "Heat", 2, ["decisions", "domain"]]);
  assert.match(slice!.next, /record_decisions.*record_domain.*answer_slice with plan "2026-12-29-overheat", slice 1/);

  // The agent tool and the command carry it too, until there is an answer.
  const code = [{ path: HEAT, start_line: 1, end_line: 1, quote: COOLING.quote }];
  const marked = await call(dir, "mark_implemented", { address: COOL, code });
  assert.deepEqual(marked.slice_complete.map((s: any) => [s.plan, s.slice, s.rules]), [[NAME, 2, 1]]);
  const args = ["implement", COOL, "--code", `${HEAT}:1-1`, "--quote", COOLING.quote];
  assert.match((await run(dir, ...args)).out, /Slice 2 of plans\/2026-12-29-overheat\.md \(Cooling\) is fully cited: 1 of 1 rule\. Open: decisions, domain\.[\s\S]*speckeeper plans 2026-12-29-overheat --slice 2 --decisions recorded\|none --domain recorded\|none/);
  assert.equal(JSON.parse((await run(dir, ...args, "--json")).out).slice_complete.length, 1);
  await call(dir, "answer_slice", { plan: NAME, slice: 2, decisions: "none", domain: "none" });
  assert.equal("slice_complete" in (await call(dir, "mark_implemented", { address: COOL, code })), false);
  assert.doesNotMatch((await run(dir, ...args)).out, /fully cited/);
});

test("BUILD-07: a plan that is done, a rule no slice names and a project without plans ask nothing; a failure is a note", async () => {
  const done = await start({ [PLAN]: plan("done 2026-12-30", SLICES) });
  assert.deepEqual((await cite(done.project, COOL, COOLING)).slice_complete, []);
  const other = await start({ [PLAN]: plan("approved", `### 1. Heat\n- Rules: ${LASER}\n`) });
  assert.deepEqual((await cite(other.project, COOL, COOLING)).slice_complete, []);
  const none = await start({});
  const report = await cite(none.project, COOL, COOLING);
  assert.deepEqual([report.slice_complete, report.slice_note], [[], null]);

  const broken = { ...none.project, get projectRoot(): string { throw new Error("gone"); } };
  assert.deepEqual(await slicesBeside(broken, COOL), { slice_complete: [], slice_note: "the plans were not looked at: gone" });

  // A rule two slices of two plans name completes both; one that is missing keeps its slice open.
  const both = await start({ [PLAN]: plan("draft", `### 1. A\n- Rules: ${COOL}\n\n### 2. B\n- Rules: ${COOL}, combat.weapons#NOPE-01\n`), "plans/other.md": plan("approved", `### 4. C\n- Rules: ${COOL}\n`) });
  assert.deepEqual((await cite(both.project, COOL, COOLING)).slice_complete.map((s) => [s.plan, s.slice]), [[NAME, 1], ["other", 4]]);
});

test("BUILD-08: the result names the concepts and transitions that cite the slice's files, and its rules that name no concept", async () => {
  const { project } = await start();
  await cite(project, OVERHEAT, HOT);
  const [slice] = (await cite(project, LASER, SHOTS)).slice_complete;
  // radiator cites another file. The sixth shot names an actor, which is no concept.
  assert.deepEqual([slice!.concepts, slice!.transitions, slice!.rules_without_concept], [["laser"], ["overheat"], [OVERHEAT]]);

  const bare = await start(undefined, false);
  const [unmodelled] = (await cite(bare.project, COOL, COOLING)).slice_complete;
  assert.deepEqual([unmodelled!.concepts, unmodelled!.transitions, unmodelled!.rules_without_concept], [[], [], []]);
});

test("BUILD-09: an answer is kept in a committed file as one run, and the plans and the check show a slice as unanswered until then", async () => {
  const { dir, project } = await start();
  await cite(project, LASER, SHOTS);
  assert.deepEqual([await answers(project), (await loadPlans(project)).plans[0]!.unanswered, await advice(project)], [[null, null], 0, []]);
  await cite(project, OVERHEAT, HOT);
  assert.deepEqual([await answers(project), (await loadPlans(project)).plans[0]!.unanswered], [["unanswered", null], 1]);
  const [open] = await advice(project);
  assert.deepEqual([open!.code, open!.subject], ["slice-unanswered", PLAN]);
  assert.match(open!.message, /^slice 1 is fully cited/);
  assert.deepEqual((await call(dir, "check_spec", {})).advice.filter((a: any) => a.code === "slice-unanswered").length, 1);
  assert.match((await run(dir, "plans")).out, /Unanswered: 1 fully cited slice/);

  // Nothing is refused meanwhile: slice 2 is cited as usual.
  await cite(project, COOL, COOLING);
  const before = tree(dir);
  const answered = await call(dir, "answer_slice", { plan: NAME, slice: 1, decisions: "recorded", domain: "none", note: "Heat is\n a number." });
  assert.deepEqual([answered.ok, answered.title, answered.notes, answered.replaced], [true, "Heat", undefined, undefined]);
  const after = tree(dir);
  assert.deepEqual(Object.keys(after).filter((p) => after[p] !== before[p] && !p.startsWith(".speckeeper/local/")), [ANSWERS_PATH]);
  const kept = JSON.parse(readText(dir, ANSWERS_PATH)).plans[NAME]["1"];
  assert.deepEqual({ ...kept, time: null }, { decisions: "recorded", domain: "none", by: "agent", tool: "mcp.answer_slice", time: null, client: "tester 1", note: "Heat is a number." });
  const [last] = (await listRuns(project)).runs;
  assert.deepEqual([last!.command, last!.outcome, last!.args.slice(0, 3)], ["mcp.answer_slice", "succeeded", [NAME, "--slice", "1"]]);
  assert.match(git(dir, "status", "--short", "--untracked-files=all"), /\?\? \.speckeeper\/slice-answers\.json/, "Git does not ignore it");
  assert.deepEqual(await answers(project), [["recorded", "none"], "unanswered"]);
  assert.match((await advice(project))[0]!.message, /^slice 2 is fully cited/);

  // By a person, on the command line; answering again replaces.
  assert.equal((await run(dir, "plans", NAME, "--slice", "2", "--decisions", "none", "--domain", "none")).code, 0);
  const again = await run(dir, "plans", NAME, "--slice", "2", "--decisions", "none", "--domain", "recorded");
  assert.match(again.out, /Slice 2 of 2026-12-29-overheat \(Cooling\) is answered: decisions none, domain model recorded\.\n  Before: decisions none, domain model none\./);
  assert.deepEqual(await answers(project), [["recorded", "none"], ["none", "recorded"]]);
  assert.deepEqual((await advice(project)).map((a) => a.code), ["plan-built"]);
  assert.match((await run(dir, "plans", NAME)).out, /1\. Heat \(2 of 2 implemented\)\n  Answered \d{4}-\d\d-\d\d: decisions recorded, domain model none\. Heat is a number\./);
});

test("BUILD-09: a slice with open rules is answered with a note; only an unknown plan or slice is refused", async () => {
  const { dir, project } = await start();
  const early = await answerSlice(project, { plan: NAME, slice: 1, decisions: "none", domain: "none" });
  assert.equal(early.ok, true);
  assert.match(early.notes.join(), /slice 1 is not fully cited: 2 of its 2 rules are/);
  await cite(project, LASER, SHOTS);
  assert.deepEqual((await cite(project, OVERHEAT, HOT)).slice_complete, [], "it was answered ahead");

  const before = readText(dir, ANSWERS_PATH);
  await assert.rejects(call(dir, "answer_slice", { plan: "nope", slice: 1, decisions: "none", domain: "none" }), /there is no plan "nope"/);
  await assert.rejects(call(dir, "answer_slice", { plan: NAME, slice: 7, decisions: "none", domain: "none" }), /has no slice 7; it has 1, 2/);
  const refused = await run(dir, "plans", NAME, "--slice", "7", "--decisions", "none", "--domain", "none");
  assert.deepEqual([refused.code, /Nothing was kept/.test(refused.out)], [1, true]);
  for (const [args, why] of [[[NAME, "--slice", "1", "--decisions", "none"], /--domain is missing/], [[NAME, "--slice", "1", "--decisions", "maybe", "--domain", "none"], /not --decisions maybe/], [[NAME, "--domain", "none"], /name it with --slice/], [["--slice", "1"], /goes with a plan's name/]] as const) {
    const wrong = await run(dir, "plans", ...args);
    assert.notEqual(wrong.code, 0);
    assert.match(wrong.err, why);
  }
  const lock = acquireLock(project, "sync");
  try {
    await assert.rejects(answerSlice(project, { plan: NAME, slice: 2, decisions: "none", domain: "none" }), LockHeldError);
  } finally {
    lock.release();
  }
  assert.equal(readText(dir, ANSWERS_PATH), before);

  // A file left with both sides of a merge is named, never written over, and breaks neither the list nor a citation.
  put(dir, { [ANSWERS_PATH]: `<<<<<<< HEAD\n${before}` });
  assert.match((await loadPlans(project)).notes.join(), /slice-answers\.json cannot be read/);
  await assert.rejects(answerSlice(project, { plan: NAME, slice: 2, decisions: "none", domain: "none" }), /cannot be read/);
  assert.equal((await cite(project, COOL, COOLING)).slice_complete.length, 1);
  assert.ok(readText(dir, ANSWERS_PATH).startsWith("<<<<<<<"));
});

test("CITE-03: implement, adopt and renew print the citations they repaired", async () => {
  const moves: readonly (readonly string[])[] = [["implement", COOL, "--code", `${HEAT}:1-1`, "--quote", COOLING.quote], ["adopt"], ["renew", "--yes"]];
  for (const command of moves) {
    const { dir, project } = await start({});
    await cite(project, LASER, SHOTS);
    put(dir, { [WEAPONS]: `// Above.\n${readText(dir, WEAPONS)}` });
    // Adopting does something only when a spec file was edited.
    if (command[0] === "adopt") put(dir, { "specs/combat/weapons.md": readText(dir, "specs/combat/weapons.md").replace("five shots.", "5 shots.") });
    const { code, out, err } = await run(dir, ...command);
    assert.equal(code, 0, err);
    assert.match(out, /Citations repaired, because the code only moved:\n[\s\S]*combat\.domain concept laser: src\/combat\/weapons\.ts:1-1 -> src\/combat\/weapons\.ts:2-2/, command[0]);
  }
});
