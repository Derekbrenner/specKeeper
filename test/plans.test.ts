/**
 * Plans: reading plan files, joining them with the requirements, and the
 * command and the agent tool that show them. Temporary projects; no model.
 */
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkProject } from "../src/authoring/index.ts";
import { plansCommand } from "../src/cli/plans.ts";
import { resolveProject } from "../src/cli/project.ts";
import { TOOLS } from "../src/mcp/index.ts";
import { MAX_PLAN_BYTES, loadPlan, loadPlans, parsePlan } from "../src/plans/index.ts";
import { AUTOCANNON, HIT, LASER, PROJECT_TOML, SPEC, documented, fixtureText } from "./documented.ts";
import { commitAll, folder, put, readText, run, tree } from "./temp.ts";

const SETUP = { ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" };
const OVERHEAT = "combat.weapons#OVERHEAT-01";
const CODE = "src/combat/weapons.ts";

const plan = (o: { title?: string; head?: string; slices: string }): string => `# ${o.title ?? "Lasers overheat"}\n\n${o.head ?? "Status: approved\nWritten: 2026-12-29"}\n\n## Goal\nHeat.\n\n## Slices\n${o.slices}\n\n## Risks\n- Rules: combat.weapons#RISK-01\n`;
const SLICES = `### 1. Heat
- Rules: ${LASER}, ${OVERHEAT}
- Files: \`${CODE}\`
- Depends on: nothing

### 2. Hits
- Rules: ${HIT},
  ${LASER}
- Run: inline
`;

/** Three rules that cite code and a test, and OVERHEAT-01, which cites none. */
async function project(plans: Record<string, string> = {}): Promise<string> {
  const dir = documented({ content: fixtureText("document/expected-confirmed.md"), files: { ...SETUP, ...plans } });
  commitAll(dir);
  await run(dir, "add", "combat.weapons", "--prefix", "OVERHEAT", "--text", "A laser overheats after five shots in a row.", "--example", "Given five laser shots, a sixth does not fire.");
  return dir;
}

async function plans(cwd: string, ...args: string[]): Promise<{ code: number; out: string }> {
  let out = "";
  const code = await plansCommand.run(args, { cwd, stdout: (t) => (out += t), stderr: () => {} });
  return { code, out };
}

test("a plan is read as the template has it: title, status, dates, slices in order with their rules and other lines", () => {
  const parsed = parsePlan(plan({ slices: SLICES }), "2026-12-29-overheat");
  assert.deepEqual([parsed.title, parsed.status, parsed.written, parsed.finished, parsed.problems], ["Lasers overheat", "approved", "2026-12-29", null, []]);
  assert.deepEqual(parsed.slices, [
    { number: 1, title: "Heat", addresses: [LASER, OVERHEAT], details: [{ name: "Files", text: `\`${CODE}\`` }, { name: "Depends on", text: "nothing" }] },
    { number: 2, title: "Hits", addresses: [HIT, LASER], details: [{ name: "Run", text: "inline" }] },
  ]);
  // Line endings of another system, and a date only in the file's name.
  const windows = parsePlan(plan({ head: "Status: done 2027-01-03", slices: SLICES }).replaceAll("\n", "\r\n"), "2026-12-29-overheat");
  assert.deepEqual([windows.status, windows.written, windows.finished, windows.slices.map((s) => s.addresses.length), windows.problems], ["done", "2026-12-29", "2027-01-03", [2, 2], []]);
  assert.equal(parsePlan(plan({ head: "Status: done\nWritten: 2026-12-29\nFinished: 2027-01-04", slices: SLICES }), "x").finished, "2027-01-04");
});

test("what is not as a plan has it is a problem in words, and the rest is still read", () => {
  const problems = (text: string, name = "2026-12-29-x"): string => parsePlan(text, name).problems.join("\n");
  assert.match(problems(""), /no title[\s\S]*no status[\s\S]*no `## Slices` section/);
  assert.match(problems(plan({ head: "Status: someday\nWritten: 2026-02-31", slices: SLICES }), "x"), /status is "someday"[\s\S]*It has no date/);
  assert.match(problems(plan({ slices: "Nothing yet." })), /has no slice/);
  const odd = parsePlan(plan({ slices: `### Heat\n- Rules: ${LASER}, OVERHEAT-01\n\n### 2. Tests\n- Files: a.ts\n\n### 3. Tidy\n- Rules: none` }), "x");
  assert.deepEqual(odd.slices.map((s) => [s.number, s.addresses]), [[null, [LASER]], [2, []], [3, []]]);
  assert.equal(odd.problems.length, 3);
  assert.match(odd.problems.join("\n"), /"Heat" has no number[\s\S]*"OVERHEAT-01", which is not a rule's address[\s\S]*Slice 2 has no `Rules:` line/);
  // An example of a plan inside a code block is not a plan.
  assert.deepEqual(parsePlan("# How to plan\n\n```\nStatus: draft\n## Slices\n### 1. A\n```\n", "x").slices, []);
  const started = Date.now();
  parsePlan(plan({ head: `Status: ${"_".repeat(100_000)}x`, slices: `### 1. A\n- Rules: ${"a".repeat(100_000)}` }), "x");
  assert.ok(Date.now() - started < 5000, "a hostile line does not hold the reader up");
});

test("progress is worked out from the rules each time: distinct rules, stale apart, and the plan's file unchanged", async () => {
  const path = "plans/2026-12-29-overheat.md";
  const dir = await project({ [path]: plan({ slices: SLICES }) });
  const project_ = await resolveProject(dir);
  const progress = async () => (await loadPlans(project_)).plans[0]!.progress;
  const before = readText(dir, path);
  // LASER-01 is in both slices and counts once.
  assert.deepEqual(await progress(), { total: 3, implemented: 2, unimplemented: 1, stale: 0, missing: 0 });

  put(dir, { "src/heat.ts": "export const OVERHEAT_SHOTS = 5;\n" });
  assert.equal((await run(dir, "implement", OVERHEAT, "--code", "src/heat.ts:1-1", "--quote", "OVERHEAT_SHOTS = 5")).code, 0);
  assert.deepEqual(await progress(), { total: 3, implemented: 3, unimplemented: 0, stale: 0, missing: 0 });

  put(dir, { "src/heat.ts": "export const SHOTS = 6;\n" });
  assert.deepEqual(await progress(), { total: 3, implemented: 2, unimplemented: 0, stale: 1, missing: 0 });
  assert.equal(readText(dir, path), before);
});

test("a rule that is no longer in force says so: replaced and by which, retired, or not known", async () => {
  const dir = await project({ "plans/2026-12-29-old.md": plan({ slices: `### 1. All\n- Rules: ${OVERHEAT}, ${AUTOCANNON}, combat.weapons#NOPE-01, no.such#RULE-01, ${HIT}` }) });
  assert.equal((await run(dir, "reword", OVERHEAT, "--text", "A laser overheats after six shots in a row.")).code, 0);
  assert.equal((await run(dir, "remove", AUTOCANNON)).code, 0);
  const { plan: read } = (await loadPlan(await resolveProject(dir), "2026-12-29-old"))!;
  assert.deepEqual(read.slices[0]!.rules.map((r) => [r.address, r.state, r.supersededBy, r.status]), [
    [OVERHEAT, "superseded", "combat.weapons#OVERHEAT-02", null],
    [AUTOCANNON, "retired", null, null],
    ["combat.weapons#NOPE-01", "unknown", null, null],
    ["no.such#RULE-01", "unknown", null, null],
    [HIT, "in-force", null, "test-named"],
  ]);
  assert.equal(read.slices[0]!.rules[0]!.text, "A laser overheats after five shots in a row.");
  assert.deepEqual(read.progress, { total: 5, implemented: 1, unimplemented: 0, stale: 0, missing: 4 });
  assert.match(read.problems.join("\n"), /OVERHEAT-01 was replaced by combat\.weapons#OVERHEAT-02\.[\s\S]*AUTOCANNON-01 was retired[\s\S]*has no such rule[\s\S]*no document has the ID no\.such/);
});

test("plans are listed newest first, a file that is no plan with them, and nothing outside the folder is read", async () => {
  const secret = folder({ "secret.md": "# Secret\n" });
  const dir = await project({
    "plans/2026-01-05-first.md": plan({ title: "First", head: "Status: done", slices: SLICES }),
    "plans/2026-12-29-second.md": plan({ title: "Second", slices: SLICES }),
    // The date it says it was written comes before the one in its name.
    "plans/2026-01-01-third.md": plan({ title: "Third", head: "Status: draft\nWritten: 2026-06-01", slices: SLICES }),
    "plans/notes.md": "Just some notes.\n",
    "plans/2026-02-02-big.md": `# Big\n${"x".repeat(MAX_PLAN_BYTES)}`,
    "plans/more/2026-03-03-below.md": plan({ slices: SLICES }),
    "plans/list.txt": "no\n",
  });
  symlinkSync(join(secret, "secret.md"), join(dir, "plans/2026-01-02-link.md"));
  const project_ = await resolveProject(dir);
  const { plans: listed } = await loadPlans(project_);
  assert.deepEqual(listed.map((p) => p.title), ["Second", "Third", "2026-02-02-big", "First", "2026-01-02-link", "notes"]);
  assert.match(listed[2]!.problems.join(), /larger than/);
  assert.match(listed[4]!.problems.join(), /it is a link/);
  assert.match(listed[5]!.problems.join(), /no status/);
  assert.equal((await loadPlan(project_, "notes"))!.plan.text, "Just some notes.\n");
  assert.equal((await loadPlan(project_, "2026-01-02-link"))!.plan.text, null);
  for (const name of ["../README", "more/2026-03-03-below", "/etc/passwd", ""]) assert.equal(await loadPlan(project_, name), null, name);

  // A folder that is itself a link is not looked into; no folder is no plans.
  const linked = await project();
  symlinkSync(secret, join(linked, "plans"));
  const outside = await loadPlans(await resolveProject(linked));
  assert.deepEqual([outside.plans, outside.notes], [[], ["plans/ is a link and is not followed"]]);
  const none = folder();
  assert.deepEqual(await loadPlans(await resolveProject(none)), { plans: [], notes: [] });
  mkdirSync(join(none, "plans"));
  assert.match((await plans(none)).out, /No plans\. A plan is a Markdown file in plans\//);
});

test("the command and the agent tool give the same plans and progress, and change no file", async () => {
  const dir = await project({ "plans/2026-12-29-overheat.md": plan({ slices: SLICES }), "plans/notes.md": "Just some notes.\n" });
  const before = tree(dir);

  const list = await plans(dir);
  assert.equal(list.code, 0);
  assert.match(list.out, /^2026-12-29-overheat\n  Lasers overheat\n  approved; written 2026-12-29; 2 of 3 rules implemented\n/);
  assert.match(list.out, /notes\n  notes\n  no status; no date; no rules named\n  Problem: It has no title/);
  const one = await plans(dir, "2026-12-29-overheat");
  assert.match(one.out, /1\. Heat \(1 of 2 implemented\)\n  - combat\.weapons#LASER-01 \[confirmed; implemented, test created \(not run\)\] [\s\S]*OVERHEAT-01 \[confirmed; not implemented\] A laser overheats[\s\S]*  Files: `src[\s\S]*2\. Hits \(2 of 2 implemented\)\n  Unanswered: /);
  assert.match((await plans(dir, "notes")).out, /\nJust some notes\.\n$/);
  assert.equal((await plans(dir, "plans/2026-12-29-overheat.md")).out, one.out);
  await assert.rejects(plans(dir, "nope"), /there is no plan "nope"/);
  await assert.rejects(plans(dir, "a", "b"), /name one plan/);

  const json = JSON.parse((await plans(dir, "--json")).out);
  const project_ = await resolveProject(dir);
  assert.deepEqual([json.command, json.ok, json.plans], ["plans", true, (await loadPlans(project_)).plans]);
  assert.deepEqual(JSON.parse((await plans(dir, "2026-12-29-overheat", "--json")).out).plan, (await loadPlan(project_, "2026-12-29-overheat"))!.plan);

  const tool = TOOLS.find((t) => t.name === "list_plans")!;
  assert.equal(tool.annotations.readOnlyHint, true);
  const call = (input: object) => tool.call(tool.input.parse(input) as never, { launch: { cwd: dir }, client: null } as never) as Promise<Record<string, any>>;
  const listed = await call({ limit: 1 });
  assert.deepEqual([listed["total"], listed["next_cursor"], listed["plans"][0].name, listed["plans"][0].rules], [2, "1", "2026-12-29-overheat", json.plans[0].progress]);
  assert.equal((await call({ cursor: "1" }))["plans"][0].name, "notes");
  const detail = (await call({ plan: "2026-12-29-overheat" }))["plan"];
  assert.deepEqual(detail.slices.map((s: any) => s.rules.map((r: any) => [r.address, r.status])), [[[LASER, "test-named"], [OVERHEAT, "unimplemented"]], [[HIT, "test-named"], [LASER, "test-named"]]]);
  assert.deepEqual([detail.unanswered_slices, detail.slices.map((s: any) => [s.implemented, s.total, s.answer])], [1, [[1, 2, null], [2, 2, "unanswered"]]]);
  assert.equal((await call({ plan: "notes" }))["plan"].text, "Just some notes.\n");
  await assert.rejects(call({ plan: "../notes" }), /there is no plan/);
  assert.deepEqual(tree(dir), before);
  assert.ok(before[SPEC]);
});

test("VIEW-06: each slice shows how many of its rules are implemented, and the check advises on a built plan that is not done", async () => {
  const path = "plans/2026-12-29-overheat.md";
  const dir = await project({ [path]: plan({ slices: SLICES }) });
  const project_ = await resolveProject(dir);
  const counts = async () => (await loadPlan(project_, "2026-12-29-overheat"))!.plan.slices.map((s) => [s.implemented, s.total]);
  const built = async () => (await checkProject(project_)).advice.filter((a) => a.code === "plan-built");
  assert.deepEqual([await counts(), await built()], [[[1, 2], [2, 2]], []]);

  put(dir, { "src/heat.ts": "export const OVERHEAT_SHOTS = 5;\n" });
  assert.equal((await run(dir, "implement", OVERHEAT, "--code", "src/heat.ts:1-1", "--quote", "OVERHEAT_SHOTS = 5")).code, 0);
  assert.deepEqual(await counts(), [[2, 2], [2, 2]]);
  const [advice, ...more] = await built();
  assert.deepEqual([advice!.subject, more], [path, []]);
  assert.match(advice!.message, /all 3 rules it names are implemented and it is still approved: it can be closed once its slices are answered for/);
  assert.match((await plans(dir, "2026-12-29-overheat")).out, /1\. Heat \(2 of 2 implemented\)\n  Unanswered:/);

  // Marked done it is never advised about, whatever is unanswered.
  put(dir, { [path]: plan({ head: "Status: done 2026-12-30\nWritten: 2026-12-29", slices: SLICES }) });
  assert.deepEqual((await checkProject(project_)).advice.filter((a) => a.code === "plan-built" || a.code === "slice-unanswered"), []);
  assert.deepEqual((await loadPlan(project_, "2026-12-29-overheat"))!.plan.slices.map((s) => [s.implemented, s.total, s.answer]), [[2, 2, null], [2, 2, null]]);
  assert.equal((await loadPlans(project_)).plans[0]!.unanswered, 0);
  assert.doesNotMatch((await plans(dir)).out, /Unanswered/);
});
