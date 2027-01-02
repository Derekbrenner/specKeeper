/** Plans in the workspace: the list, one plan, and an open page hearing of changes. No model is called. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerSlice } from "../../src/plans/index.ts";
import { API, projectApi } from "../../src/server/shared/api.ts";
import { PlanDetailResponseSchema, PlanListResponseSchema } from "../../src/server/shared/model.ts";
import { HIT, LASER, PROJECT_TOML, documented, fixtureText } from "../documented.ts";
import { commitAll, put, run, tree } from "../temp.ts";
import { testApp } from "./helpers.ts";
import type { TestApp } from "./helpers.ts";

const OVERHEAT = "combat.weapons#OVERHEAT-01";
const PLAN = "plans/2026-12-29-overheat.md";
const TEXT = `# Lasers overheat

Status: approved
Written: 2026-12-29

## Slices
### 1. Heat
- Rules: ${OVERHEAT}, ${LASER}
- Approach: count shots, as ${HIT} does. <script>alert(1)</script>

## Risks
None. See combat.weapons#NOPE-01.
`;

async function project(plans: Record<string, string>): Promise<string> {
  const dir = documented({ content: fixtureText("document/expected-confirmed.md"), files: { ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n", ...plans } });
  commitAll(dir);
  await run(dir, "add", "combat.weapons", "--prefix", "OVERHEAT", "--text", "A laser overheats after five shots in a row.", "--example", "Given five laser shots, a sixth does not fire.");
  return dir;
}
const list = async (t: TestApp) => PlanListResponseSchema.parse((await t.get(API.plans)).body);
const detail = async (t: TestApp, name: string) => PlanDetailResponseSchema.parse((await t.get(`${API.planDetail}?name=${encodeURIComponent(name)}`)).body);

test("the plans are listed newest first with title, date, status and progress, and a project without any gives an empty list", async () => {
  const t = testApp(await project({ [PLAN]: TEXT, "plans/2026-01-02-done.md": TEXT.replace("approved", "done 2026-01-09").replace("2026-12-29", "2026-01-02").replace(`${OVERHEAT}, `, "") }));
  const { plans } = await list(t);
  assert.deepEqual(plans.map((p) => [p.name, p.title, p.status, p.written, p.finished, p.progress.implemented, p.progress.total]), [
    ["2026-12-29-overheat", "Lasers overheat", "approved", "2026-12-29", null, 1, 2],
    ["2026-01-02-done", "Lasers overheat", "done", "2026-01-02", "2026-01-09", 1, 1],
  ]);
  assert.deepEqual((await list(testApp(await project({})))).plans, []);
});

test("one plan has its slices with the rules' wording, status and page, and its text as nodes, never as HTML", async () => {
  const dir = await project({ [PLAN]: TEXT });
  const before = tree(dir);
  const { plan } = await detail(testApp(dir), "2026-12-29-overheat");
  assert.deepEqual(plan.slices[0]!.rules.map((r) => [r.address, r.label, r.status, r.link]), [
    [OVERHEAT, "confirmed", "unimplemented", { docKey: "combat.weapons", ruleKey: "OVERHEAT-01" }],
    [LASER, "confirmed", "test-named", { docKey: "combat.weapons", ruleKey: "LASER-01" }],
  ]);
  assert.equal(plan.slices[0]!.rules[0]!.text, "A laser overheats after five shots in a row.");
  const text = JSON.stringify(plan.rich);
  assert.match(text, /"kind":"rule","docKey":"combat\.weapons","ruleKey":"HIT-01"/);
  assert.match(text, /"kind":"missing-rule"/);
  assert.match(text, /"t":"raw","v":"<script>"/);
  assert.deepEqual(tree(dir), before);
});

test("VIEW-06, BUILD-09: a slice has its counts and its answer, a plan how many are unanswered, and an open page hears of an answer", async () => {
  const cited = TEXT.replace(`${OVERHEAT}, `, "");
  const t = testApp(await project({ [PLAN]: `${TEXT.replace("## Risks", `### 2. Hits\n- Rules: ${LASER}\n\n## Risks`)}`, "plans/2026-01-02-done.md": cited.replace("approved", "done 2026-01-09").replace("2026-12-29", "2026-01-02") }), { pollMs: 25 });
  const slices = async (name: string) => (await detail(t, name)).plan.slices.map((s) => [s.implemented, s.total, s.answer]);
  assert.deepEqual((await list(t)).plans.map((p) => p.unanswered), [1, 0]);
  assert.deepEqual(await slices("2026-12-29-overheat"), [[1, 2, null], [1, 1, "unanswered"]]);
  assert.deepEqual(await slices("2026-01-02-done"), [[1, 1, null]], "nobody is asked about a plan that is done");

  const { workspace } = await t.host.open(t.id);
  const { revision } = await list(t);
  await answerSlice(workspace.location as never, { plan: "2026-12-29-overheat", slice: 2, decisions: "recorded", domain: "none", note: "Hits." });
  const after = await list(t);
  assert.notEqual(after.revision, revision, "an open page asks again");
  assert.equal(after.plans[0]!.unanswered, 0);
  const answer = (await detail(t, "2026-12-29-overheat")).plan.slices[1]!.answer;
  assert.deepEqual({ ...(answer as object), time: null }, { decisions: "recorded", domain: "none", time: null, note: "Hits." });
});

test("a plan whose rule was replaced links to both, and a file that is no plan is shown with what is wrong", async () => {
  const dir = await project({ [PLAN]: TEXT, "plans/notes.md": "Just *notes*.\n" });
  await run(dir, "reword", OVERHEAT, "--text", "A laser overheats after six shots in a row.");
  const t = testApp(dir);
  const [old] = (await detail(t, "2026-12-29-overheat")).plan.slices[0]!.rules;
  assert.deepEqual([old!.state, old!.link?.ruleKey, old!.supersededBy, old!.supersededByLink?.ruleKey], ["superseded", "OVERHEAT-01", "combat.weapons#OVERHEAT-02", "OVERHEAT-02"]);
  const { plan } = await detail(t, "notes");
  assert.match(plan.problems.join("\n"), /no title[\s\S]*no status/);
  assert.equal(plan.rich!.length, 1);
});

test("an open page hears of a change to a plan and of a rule marked implemented, and then reads the new progress", async () => {
  const dir = await project({ [PLAN]: TEXT });
  const t = testApp(dir, { pollMs: 25 });
  const { workspace } = await t.host.open(t.id);
  const heard: string[] = [];
  const stop = workspace.subscribe((revision) => heard.push(revision));
  const news = async (change: () => void | Promise<unknown>): Promise<void> => {
    const { revision } = await list(t);
    // The first look only sets the mark that changes are measured from.
    await new Promise((r) => setTimeout(r, 200));
    await change();
    for (let i = 0; i < 400 && !(heard.length > 0 && heard.at(-1) !== revision); i += 1) await new Promise((r) => setTimeout(r, 25));
    assert.ok(heard.length > 0 && heard.at(-1) !== revision, "a change was heard");
  };
  try {
    await news(() => put(dir, { [PLAN]: TEXT.replace("Lasers overheat", "Lasers run hot") }));
    assert.equal((await list(t)).plans[0]!.title, "Lasers run hot");
    await news(() => put(dir, { "plans/2026-12-30-next.md": TEXT }));
    assert.equal((await list(t)).plans.length, 2);
    put(dir, { "src/heat.ts": "export const OVERHEAT_SHOTS = 5;\n" });
    assert.equal((await list(t)).plans[0]!.progress.implemented, 1);
    await news(() => run(dir, "implement", OVERHEAT, "--code", "src/heat.ts:1-1", "--quote", "OVERHEAT_SHOTS = 5"));
    assert.equal((await list(t)).plans[0]!.progress.implemented, 2);
  } finally {
    stop();
  }
});

test("the plan routes answer a signed-in page alone, for a tracked project, and take no path", async () => {
  const t = testApp(await project({ [PLAN]: TEXT }));
  for (const route of [API.plans, `${API.planDetail}?name=2026-12-29-overheat`]) {
    assert.equal((await t.app.inject({ method: "GET", url: t.url(route), headers: { host: t.page["host"]! } })).statusCode, 401, route);
    assert.equal((await t.app.inject({ method: "GET", url: t.url(route), headers: { ...t.page, origin: "http://evil.example" } })).statusCode, 403, route);
    assert.equal((await t.app.inject({ method: "GET", url: projectApi("aaaaaaaaaaaa", route), headers: t.page })).statusCode, 404, route);
  }
  assert.equal((await t.get(API.planDetail)).status, 400);
  for (const name of ["nope", "../specs/combat/weapons", "/etc/passwd"]) assert.equal((await t.get(`${API.planDetail}?name=${encodeURIComponent(name)}`)).status, 404, name);
});
