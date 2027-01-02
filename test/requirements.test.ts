/**
 * Implementation status, the requirements list and the actions on it:
 * `speckeeper requirements`, `add` and `implement`, the functions behind
 * them, what `context` shows and what `sync` does with a requirement that is
 * not implemented yet. In temporary directories; no model is ever called.
 */
import assert from "node:assert/strict";
import { cpSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { formatRequirements } from "../src/cli/requirements.ts";
import type { RequirementsReport } from "../src/cli/requirements.ts";
import { documentPath } from "../src/cli/new.ts";
import { resolveProject } from "../src/cli/project.ts";
import type { ContextReport } from "../src/context/index.ts";
import { loadSpecSet } from "../src/documents/index.ts";
import { evidencePath, loadEvidence, parseEvidence, serializeEvidence } from "../src/evidence/index.ts";
import type { RuleEvidence } from "../src/evidence/index.ts";
import { TOOLS } from "../src/mcp/index.ts";
import { REPLAY_VARIABLE } from "../src/model/index.ts";
import type { SyncReport } from "../src/pipeline/index.ts";
import {
  STATUS_TAGS,
  addRequirement,
  buildRequirements,
  clearImplementation,
  defaultPrefix,
  documentPathFor,
  loadRequirement,
  loadRequirements,
  markImplemented,
  ruleStatus,
} from "../src/requirements/index.ts";
import type { AddRequirementReport, ImplementReport, SourceReader } from "../src/requirements/index.ts";
import { ReviewModelSchema } from "../src/review/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { ReviewSchema } from "../src/server/shared/model.ts";
import { AUTOCANNON, EVIDENCE, HIT, LASER, PROJECT_TOML, SPEC, documented, evidenceOf, fixtureText } from "./documented.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, folder, git, put, readText, repository, run, tree } from "./temp.ts";

const AGENT = { via: "agent", tool: "mcp.add_requirement", client: "test-client 1.0" } as const;
const OVERHEAT = "combat.weapons#OVERHEAT-01";
const OVERHEAT_TEXT = "A laser overheats after five shots in a row.";
const OVERHEAT_EXAMPLE = "Given five laser shots on ticks 1 to 5, a sixth on tick 6 does not fire.";
const QUOTE = "target.health -= LASER_DAMAGE;";
const TEST = { path: "src/combat/weapons.test.ts", name: "laser damages on the firing tick" };

const json = async <T>(dir: string, ...argv: string[]): Promise<{ code: number; value: T }> => {
  const { code, out } = await run(dir, ...argv, "--json");
  return { code, value: JSON.parse(out) as T };
};
const list = async (dir: string, ...argv: string[]): Promise<RequirementsReport> => (await json<RequirementsReport>(dir, "requirements", ...argv)).value;
const entry = (dir: string, id: string, document = "combat.weapons"): RuleEvidence | undefined => {
  const parsed = parseEvidence(readText(dir, evidencePath(document)), document);
  assert.ok(parsed.ok);
  return parsed.file.rules[id];
};

/** The fixture project, set up and committed, with LASER-01 confirmed: one confirmed rule and two observed, all citing code. */
async function project(): Promise<string> {
  const dir = documented({ content: fixtureText("document/expected-confirmed.md"), files: { ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" } });
  commitAll(dir);
  return dir;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

test("status is worked out from the evidence and the cited files: unimplemented, implemented, test-named, stale", () => {
  const file = "export function fire(target) {\n  target.health -= 10;\n}\n";
  const reader = (files: Record<string, string>): SourceReader => (path) => (path in files ? { ok: true, text: files[path]! } : { ok: false, reason: "missing" });
  const source = { path: "src/a.ts", lines: [2, 2] as [number, number], quote: "target.health -= 10;" };
  const named = { path: "src/a.test.ts", name: "fires" };
  const read = reader({ "src/a.ts": file, "src/a.test.ts": 'test("fires", () => {});\n' });

  assert.equal(ruleStatus(null, read).status, "unimplemented");
  assert.equal(ruleStatus({ sources: [], tests: [named] }, read).status, "unimplemented", "a test without code implements nothing");
  assert.equal(ruleStatus({ sources: [source], tests: [] }, read).status, "implemented");
  assert.equal(ruleStatus({ sources: [source], tests: [named] }, read).status, "test-named");
  // The test must exist under that name; otherwise the rule is implemented and no more.
  const renamed = ruleStatus({ sources: [source], tests: [{ ...named, name: "fires twice" }] }, read);
  assert.deepEqual([renamed.status, renamed.tests[0]!.state, renamed.notes], ["implemented", "missing", ['src/a.test.ts has no test named "fires twice"']]);

  // The quote a few lines further down is the same code: still implemented, and the report says where it is now.
  const moved = ruleStatus({ sources: [source], tests: [] }, reader({ "src/a.ts": `// a comment\n\n${file}` }));
  assert.deepEqual([moved.status, moved.code[0]!.state, moved.code[0]!.now], ["implemented", "moved", [4, 4]]);
  // The quote gone, or the file gone: it was implemented, and the citation is stale now.
  const changed = ruleStatus({ sources: [source], tests: [named] }, reader({ "src/a.ts": file.replace("-= 10", "-= 12"), "src/a.test.ts": 'test("fires", () => {});\n' }));
  assert.deepEqual([changed.status, changed.code[0]!.state], ["stale", "missing"]);
  assert.match(changed.notes[0]!, /src\/a\.ts:2-2 no longer holds the cited quote/);
  assert.equal(ruleStatus({ sources: [source], tests: [] }, reader({})).status, "stale");
  // A file that may not be read says nothing either way: the record stands.
  assert.equal(ruleStatus({ sources: [source], tests: [] }, () => ({ ok: false, reason: "excluded" })).status, "implemented");
  // Without a reader nothing is checked: the record alone.
  const recorded = ruleStatus({ sources: [source], tests: [named] }, null);
  assert.deepEqual([recorded.status, recorded.code[0]!.state, recorded.tests[0]!.state], ["test-named", "unchecked", "unchecked"]);

  // An open set: every tag has a meaning to show, and none claims that a test passes.
  assert.deepEqual(STATUS_TAGS.map((s) => s.tag), ["unimplemented", "implemented", "test-named", "stale"]);
  assert.match(STATUS_TAGS[2].meaning, /whether it passes is not known/);
});

test("requirements lists every rule with label, status, origin and citations, and filters them", async () => {
  const dir = await project();
  const before = tree(dir);
  const all = await list(dir);
  assert.deepEqual(all.requirements.map((r) => [r.address, r.label, r.status, r.origin]), [
    [HIT, "observed", "test-named", "document"],
    [LASER, "confirmed", "test-named", "document"],
    [AUTOCANNON, "observed", "test-named", "document"],
  ]);
  assert.deepEqual([all.checked, all.counts.total, all.counts.status, all.counts.label], [true, 3, { "test-named": 3 }, { observed: 2, confirmed: 1 }]);
  const laser = all.requirements[1]!;
  assert.deepEqual(laser.code.map((c) => [c.path, c.lines, c.state]), [["src/combat/weapons.ts", [14, 17], "found"]]);
  assert.deepEqual(laser.tests, [{ ...TEST, state: "found" }]);
  assert.deepEqual([laser.examples, laser.entered, laser.implemented], [["Given a laser hit on tick 42, target health drops by 10 on tick 42."], null, null]);

  assert.deepEqual((await list(dir, "--status", "unimplemented")).requirements, []);
  assert.deepEqual((await list(dir, "--label", "confirmed")).requirements.map((r) => r.address), [LASER]);
  assert.deepEqual((await list(dir, "--origin", "agent")).matched, 0);
  assert.deepEqual((await list(dir, "--document", "combat.weapons", "--text", "three ticks")).requirements.map((r) => r.address), [AUTOCANNON]);
  assert.equal((await list(dir, "--path", "src/combat/weapons.ts")).matched, 3);
  assert.deepEqual([(await list(dir, "--path", "lib")).matched, (await list(dir, "--path", "lib")).notes], [0, ["no document covers lib"]]);
  assert.equal((await run(dir, "requirements", "--status", "done")).code, 2, "an unknown status is a usage error at the command line");
  assert.equal((await run(dir, "requirements", "--path", "../elsewhere")).code, 2);

  // In words: the label and the status side by side, a test named and never said to pass (REV-05).
  const { out } = await run(dir, "requirements");
  assert.ok(out.includes(`- ${LASER} [confirmed; implemented, test created (not run)] A laser hit`), out);
  assert.ok(out.includes('    Test, not run: src/combat/weapons.test.ts "laser damages on the firing tick"'));
  assert.doesNotMatch(out, /pass/i);
  assert.deepEqual(tree(dir), before, "listing writes nothing");

  // The pure function gives the same from the same input, and the record alone without a reader.
  const found = await resolveProject(dir);
  const [set, evidence] = await Promise.all([loadSpecSet(found), loadEvidence(dir)]);
  const recorded = buildRequirements({ projectId: found.id, exclude: found.exclude, set, evidence, readSource: null, filter: { status: ["test-named"] } });
  assert.deepEqual([recorded.checked, recorded.matched, recorded.requirements[0]!.code[0]!.state], [false, 3, "unchecked"]);
  assert.equal(formatRequirements({ command: "requirements", ok: true, filter: { status: [], label: [], origin: [], document: [], path: [], text: null }, ...recorded }).split("\n")[0], "3 rules: 3 test-named.");
});

test("REQ-11: a rule that names an existing test is test-named, and verified as a filter still finds it", async () => {
  const dir = documented();
  commitAll(dir);
  const listed = async (status: string): Promise<RequirementsReport> => JSON.parse((await run(dir, "requirements", "--status", status, "--json")).out);
  const now = await listed("test-named");
  assert.deepEqual([now.matched, now.counts.status, now.requirements.map((r) => r.status)], [3, { "test-named": 3 }, ["test-named", "test-named", "test-named"]]);
  assert.deepEqual(await listed("verified"), now);
  const call = async (input: object): Promise<any> => {
    const tool = TOOLS.find((t) => t.name === "list_requirements")!;
    return tool.call(tool.input.parse(input) as never, { launch: { cwd: dir }, client: null } as never);
  };
  const old = await call({ status: ["verified"] });
  assert.deepEqual([old.matched, old.counts.by_status, old.requirements[0].status], [3, { "test-named": 3 }, "test-named"]);
  // --mark takes the same filters, and both names find the same rules.
  const mark = async (status: string) => { const { code, out } = await run(dir, "implement", "--mark", "--status", status, "--dry-run"); return [code, out]; };
  assert.deepEqual(await mark("verified"), await mark("test-named"));
  assert.notDeepEqual(await mark("verified"), await mark("stale"));
  const unknown = await run(dir, "requirements", "--status", "tested");
  assert.deepEqual([unknown.code, /unimplemented, implemented, test-named, stale/.test(unknown.err), /verified/.test(unknown.err)], [2, true, false]);
});

// ---------------------------------------------------------------------------
// Add
// ---------------------------------------------------------------------------

test("add writes a confirmed rule with its examples; a person's is of hand origin, an agent's of agent origin, and both are runs", async () => {
  const dir = await project();
  const found = await resolveProject(dir);
  const added = await addRequirement(found, { document: "combat.weapons", prefix: "OVERHEAT", text: OVERHEAT_TEXT, examples: [OVERHEAT_EXAMPLE], note: "asked for in the planning chat" }, { acting: AGENT });
  assert.deepEqual([added.ok, added.address, added.label, added.status, added.origin, added.documentCreated, added.message], [true, OVERHEAT, "confirmed", "unimplemented", "agent", false, null]);
  const spec = readText(dir, SPEC);
  assert.ok(spec.includes(`- [OVERHEAT-01] ${OVERHEAT_TEXT}\n`), "confirmed: no marker");
  assert.ok(spec.includes(`- [OVERHEAT-01] ${OVERHEAT_EXAMPLE}\n`));
  assert.equal((await run(dir, "check")).code, 0);

  // The audit trail: which tool, when, who called it and why. The origin field stays one the workspace knows.
  const recorded = entry(dir, "OVERHEAT-01")!;
  assert.deepEqual([recorded.origin, recorded.model, recorded.sources, recorded.tests], ["hand", null, [], []]);
  assert.deepEqual({ ...recorded.entered, time: null }, { via: "agent", tool: "mcp.add_requirement", time: null, client: "test-client 1.0", note: "asked for in the planning chat" });

  // A person at the command line: the same rule shape, hand origin.
  const typed = await json<AddRequirementReport>(dir, "add", "combat.weapons", "--prefix", "SHIELD", "--text", "Shields absorb damage before health.", "--example", "Given 5 shield and a 10 damage hit, shield is 0 and health drops by 5.");
  assert.deepEqual([typed.code, typed.value.address, typed.value.origin], [0, "combat.weapons#SHIELD-01", "hand"]);
  assert.equal(entry(dir, "SHIELD-01")!.entered!.via, "cli");

  const model = await loadRequirements(found, { filter: { status: ["unimplemented"] } });
  assert.deepEqual(model.requirements.map((r) => [r.address, r.label, r.status, r.origin]), [
    [OVERHEAT, "confirmed", "unimplemented", "agent"],
    ["combat.weapons#SHIELD-01", "confirmed", "unimplemented", "hand"],
  ]);
  // What agents added is one filter away.
  assert.deepEqual((await list(dir, "--origin", "agent")).requirements.map((r) => r.address), [OVERHEAT]);
  assert.match((await run(dir, "requirements", "--origin", "agent")).out, /Added by an agent \(mcp\.add_requirement, test-client 1\.0\) on \d{4}-\d\d-\d\d: asked for in the planning chat/);

  // Each is a run, named after what did it (REV-07).
  const runs = (await listRuns(found)).runs;
  assert.deepEqual(runs.map((r) => [r.command, r.outcome, r.write.rules.added]).reverse(), [
    ["mcp.add_requirement", "succeeded", [OVERHEAT]],
    ["add", "succeeded", ["combat.weapons#SHIELD-01"]],
  ]);
  assert.ok(runs[1]!.args.includes(OVERHEAT_TEXT));
});

test("add creates the document where `new` would, numbers from a default prefix, and refuses what it cannot write", async () => {
  const dir = repository({ ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" });
  const found = await resolveProject(dir);
  assert.equal(documentPathFor("specs", "combat.beam-weapons"), documentPath("specs", "combat.beam-weapons"));
  assert.deepEqual(["combat.beam-weapons", "ui", "a.2d-map", "x.y_z"].map(defaultPrefix), ["BEAM", "UI", "MAP", "Y"]);

  const first = await addRequirement(found, { document: "combat.beam-weapons", text: "A beam hits every target on its line.", examples: ["Given two targets in a row, both lose health."], paths: ["src/beam/**"] });
  assert.deepEqual([first.ok, first.address, first.path, first.documentCreated], [true, "combat.beam-weapons#BEAM-01", "specs/combat/beam-weapons.md", true]);
  assert.match(readText(dir, first.path), /^---\nschema: 1\nid: combat\.beam-weapons\nkind: behavior\nstatus: draft\ntitle: Beam weapons\npaths:\n {2}- src\/beam\/\*\*\n---\n/);
  const second = await addRequirement(found, { document: "combat.beam-weapons", text: "A beam stops at the first wall.", examples: ["Given a wall between, the far target keeps its health."] });
  assert.deepEqual([second.address, second.documentCreated], ["combat.beam-weapons#BEAM-02", false]);
  assert.equal((await run(dir, "check")).code, 0);

  // What is under version control: a refusal the write path makes (an ID in use) is kept as a failed run, in local state.
  const kept = (): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/local/")));
  const before = kept();
  const runsBefore = (await listRuns(found)).runs.length;
  const refused = async (input: Record<string, unknown>, why: RegExp): Promise<void> => {
    const report = await addRequirement(found, { document: "combat.beam-weapons", text: "Another rule.", examples: ["An example."], ...input } as never);
    assert.deepEqual([report.ok, report.address], [false, null], JSON.stringify(input));
    assert.match(report.message!, why);
  };
  await refused({ text: "A beam stops at the first wall" }, /already has this rule, in the same words, as combat\.beam-weapons#BEAM-02/);
  await refused({ id: "BEAM-01" }, /BEAM-01/);
  await refused({ text: "{observed} A rule that claims a label." }, /text: must not start with braces/);
  await refused({ text: "Two\nlines." }, /text: must be a single line/);
  await refused({ text: "x".repeat(5000) }, /text: must be at most 2000 characters/);
  await refused({ examples: [] }, /examples: give at least one example/);
  await refused({ document: "../../outside" }, /document: must be a document ID/);
  await refused({ id: "BEAM-09", prefix: "BEAM" }, /give id or prefix, not both/);
  await refused({ surprise: true }, /Unrecognized key/);
  assert.deepEqual(kept(), before, "a refusal writes nothing");
  assert.deepEqual((await listRuns(found)).runs.slice(0, -runsBefore).map((r) => [r.command, r.outcome]), [["add", "failed"]], "input that fails validation starts no run; the ID refusal is a failed one");

  // Dry run: the address it would get, and nothing written.
  const dry = await addRequirement(found, { document: "combat.beam-weapons", text: "A beam costs energy.", examples: ["Given 10 energy, a shot leaves 8."] }, { dryRun: true });
  assert.deepEqual([dry.ok, dry.address, dry.write.outcome], [true, "combat.beam-weapons#BEAM-03", "dry-run"]);
  assert.deepEqual(kept(), before);
});

test("add leaves a spec file with uncommitted changes alone when told to respect them, and says so", async () => {
  const dir = await project();
  const found = await resolveProject(dir);
  writeFileSync(join(dir, SPEC), readText(dir, SPEC).replace("Resolve weapon fire", "Resolve all weapon fire"));
  const before = readText(dir, SPEC);
  const held = await addRequirement(found, { document: "combat.weapons", prefix: "OVERHEAT", text: OVERHEAT_TEXT, examples: [OVERHEAT_EXAMPLE] }, { allowDirty: false });
  assert.deepEqual([held.ok, held.address], [false, null]);
  assert.match(held.message!, /specs\/combat\/weapons\.md: the file has uncommitted changes; commit it or pass --allow-dirty/);
  assert.equal(readText(dir, SPEC), before);
  // A person's own addition goes in beside their edit, as `confirm` does.
  const done = await addRequirement(found, { document: "combat.weapons", prefix: "OVERHEAT", text: OVERHEAT_TEXT, examples: [OVERHEAT_EXAMPLE] });
  assert.equal(done.address, OVERHEAT);
  assert.ok(readText(dir, SPEC).includes("Resolve all weapon fire"));
});

// ---------------------------------------------------------------------------
// Mark implemented
// ---------------------------------------------------------------------------

test("implement checks every reference first: refused with the reason, then implemented, then verified once a test is named", async () => {
  const dir = await project();
  const found = await resolveProject(dir);
  await addRequirement(found, { document: "combat.weapons", prefix: "OVERHEAT", text: OVERHEAT_TEXT, examples: [OVERHEAT_EXAMPLE] }, { acting: AGENT });
  commitAll(dir);
  // The agent writes the code and a test, and has not committed them.
  put(dir, {
    "src/combat/heat.ts": "export const OVERHEAT_SHOTS = 5;\n\nexport function overheated(shots: number): boolean {\n  return shots >= OVERHEAT_SHOTS;\n}\n",
    "src/combat/heat.test.ts": 'test("a sixth shot in a row does not fire", () => {\n  assert.equal(overheated(5), true);\n});\n',
  });
  const before = readText(dir, EVIDENCE);
  const refuse = async (input: Record<string, unknown>, kind: string, why: RegExp): Promise<void> => {
    const report = await markImplemented(found, { address: OVERHEAT, ...input } as never);
    assert.deepEqual([report.ok, report.outcome, report.status], [false, "refused", null], JSON.stringify(input));
    assert.equal(report.problems[0]?.kind ?? "input", kind, report.message!);
    assert.match(report.message!, why);
    assert.equal(readText(dir, EVIDENCE), before, "nothing is recorded while a reference does not hold");
  };
  const at = (lines: [number, number], quote: string, path = "src/combat/heat.ts") => ({ code: [{ path, lines, quote }] });
  await refuse(at([3, 5], "return shots > OVERHEAT_SHOTS;"), "quote", /src\/combat\/heat\.ts:3-5: the quote is not in src\/combat\/heat\.ts: it must be text of the file/);
  await refuse(at([1, 2], "return shots >= OVERHEAT_SHOTS;"), "quote", /the quote is not in lines 1-2 of src\/combat\/heat\.ts; it is at lines 4-4/);
  await refuse(at([4, 9], "return shots >= OVERHEAT_SHOTS;"), "range", /src\/combat\/heat\.ts has 5 lines, so lines 4-9 are not in it/);
  await refuse(at([1, 1], "x", "src/combat/missing.ts"), "path", /src\/combat\/missing\.ts does not exist in the project/);
  await refuse(at([3, 5], "}"), "quote", /holds no letter or digit/);
  await refuse({ ...at([3, 5], "return shots >= OVERHEAT_SHOTS;"), tests: [{ path: "src/combat/heat.test.ts", name: "a seventh shot" }] }, "test", /src\/combat\/heat\.test\.ts holds no test named "a seventh shot"/);
  await refuse({ tests: [{ path: "src/combat/heat.test.ts", name: "a sixth shot in a row does not fire" }] }, "input", /no code is cited for this rule yet/);
  await refuse({}, "input", /cite code, name a test, or both/);

  // Correctly: implemented. The quote is kept as the file has it, and the code was only in the working tree.
  const done = await markImplemented(found, { address: OVERHEAT, ...at([3, 5], "  return shots >= OVERHEAT_SHOTS;  ") }, { acting: { via: "agent", tool: "mcp.mark_implemented" } });
  assert.deepEqual([done.ok, done.outcome, done.status, done.codeState], [true, "recorded", "implemented", { committed: false, commit: null }]);
  assert.deepEqual(done.code, [{ path: "src/combat/heat.ts", lines: [3, 5], quote: "return shots >= OVERHEAT_SHOTS;" }]);
  assert.equal(readText(dir, SPEC), fixtureText("document/expected-confirmed.md").replace("\n## Examples", `- [OVERHEAT-01] ${OVERHEAT_TEXT}\n\n## Examples`) + `- [OVERHEAT-01] ${OVERHEAT_EXAMPLE}\n`, "the Markdown carries no status");
  let recorded = entry(dir, "OVERHEAT-01")!;
  assert.deepEqual([recorded.commit, recorded.implemented!.commit, recorded.implemented!.by, recorded.implemented!.tool, recorded.entered!.via], ["unknown", null, "agent", "mcp.mark_implemented", "agent"]);
  assert.deepEqual((await loadRequirement(found, OVERHEAT))!.codeState, "working-tree");

  // With the test: test-named, which is "a test was created" and nothing about its result.
  const tested = await markImplemented(found, { address: OVERHEAT, tests: [{ path: "src/combat/heat.test.ts", name: "a sixth shot in a row does not fire" }] });
  assert.deepEqual([tested.ok, tested.status, tested.code.length, tested.tests.length], [true, "test-named", 1, 1]);
  const text = (await run(dir, "implement", OVERHEAT, "--test", "src/combat/heat.test.ts::a sixth shot in a row does not fire")).out;
  assert.match(text, /combat\.weapons#OVERHEAT-01: implemented, test created \(not run\) \(already recorded\)\./);
  assert.doesNotMatch(text, /pass/i);

  // Committed: marking again records the commit. The same facts twice change no bytes.
  const head = commitAll(dir);
  const again = await json<ImplementReport>(dir, "implement", OVERHEAT, "--code", "src/combat/heat.ts:3-5", "--quote", "return shots >= OVERHEAT_SHOTS;");
  assert.deepEqual([again.code, again.value.outcome, again.value.status, again.value.codeState], [0, "recorded", "test-named", { committed: true, commit: head }]);
  recorded = entry(dir, "OVERHEAT-01")!;
  assert.deepEqual([recorded.commit, recorded.implemented!.commit, recorded.implemented!.by, recorded.tests.length], [head, head, "person", 1]);
  const bytes = readText(dir, EVIDENCE);
  assert.equal((await markImplemented(found, { address: OVERHEAT, ...at([3, 5], "return shots >= OVERHEAT_SHOTS;") })).outcome, "unchanged");
  assert.equal(readText(dir, EVIDENCE), bytes);
  assert.equal((await loadRequirement(found, OVERHEAT))!.codeState, "committed");

  // Each mark is a run, named after what made it, also when it found nothing to change; the refusals are not.
  const runs = (await listRuns(found)).runs.filter((r) => r.command.includes("implement"));
  assert.deepEqual(runs.map((r) => [r.command, r.outcome, r.write.filesWritten.length]).reverse(), [
    ["mcp.mark_implemented", "succeeded", 1],
    ["implement", "succeeded", 1],
    ["implement", "succeeded", 0],
    ["implement", "succeeded", 1],
    ["implement", "succeeded", 0],
  ]);
  assert.equal((await run(dir, "check")).code, 0);
});

test("a citation goes stale when the code changes, shows as moved when it only shifted, and can be cleared or replaced", async () => {
  const dir = await project();
  const found = await resolveProject(dir);
  await addRequirement(found, { document: "combat.weapons", prefix: "OVERHEAT", text: OVERHEAT_TEXT, examples: [OVERHEAT_EXAMPLE] });
  put(dir, { "src/combat/heat.ts": "export function overheated(shots: number): boolean {\n  return shots >= 5;\n}\n" });
  assert.equal((await markImplemented(found, { address: OVERHEAT, code: [{ path: "src/combat/heat.ts", lines: [1, 3], quote: "return shots >= 5;" }] })).status, "implemented");
  const status = async (): Promise<unknown[]> => {
    const r = (await loadRequirements(found)).requirements.find((x) => x.address === OVERHEAT)!;
    return [r.status, r.code[0]!.state, r.code[0]!.now];
  };
  assert.deepEqual(await status(), ["implemented", "found", null]);

  // Lines above it are added: the same code, further down.
  put(dir, { "src/combat/heat.ts": "// Heat.\n\n\n\nexport function overheated(shots: number): boolean {\n  return shots >= 5;\n}\n" });
  assert.deepEqual(await status(), ["implemented", "moved", [6, 6]]);

  // The code changes: it was implemented, and the citation no longer holds.
  put(dir, { "src/combat/heat.ts": "export function overheated(shots: number): boolean {\n  return shots >= 6;\n}\n" });
  assert.deepEqual(await status(), ["stale", "missing", null]);
  assert.deepEqual((await list(dir, "--status", "stale")).requirements.map((r) => [r.address, r.notes]), [[OVERHEAT, ["src/combat/heat.ts:1-3 no longer holds the cited quote"]]]);
  assert.match((await run(dir, "requirements", "--status", "stale")).out, /\[confirmed; citation stale\].*\n.*\n {4}Code: src\/combat\/heat\.ts:1-3, no longer there/);
  // The record alone still says implemented: staleness is seen by looking, not stored.
  assert.equal((await list(dir, "--no-check")).requirements.find((r) => r.address === OVERHEAT)!.status, "implemented");
  // context shows the status too, as fields added to what it printed before.
  const context = (await json<ContextReport>(dir, "context", "src/combat")).value.documents[0]!.rules;
  assert.deepEqual(context.map((r) => [r.address.split("#")[1], r.label, r.standing, r.status, r.origin]), [
    ["HIT-01", "observed", "behavior", "test-named", "document"],
    ["LASER-01", "confirmed", "intent", "test-named", "document"],
    ["AUTOCANNON-01", "observed", "behavior", "test-named", "document"],
    ["OVERHEAT-01", "confirmed", "intent", "stale", "hand"],
  ]);
  assert.match((await run(dir, "context", "OVERHEAT")).out, /OVERHEAT-01 \[confirmed intent\] .*\n.*\n {4}Source: src\/combat\/heat\.ts:1-3\n {4}Status: citation stale\n/);

  // Replace the citation with one that holds, or clear it: no JSON is edited by hand.
  const replaced = await markImplemented(found, { address: OVERHEAT, code: [{ path: "src/combat/heat.ts", lines: [2, 2], quote: "return shots >= 6;" }] });
  assert.deepEqual([replaced.outcome, replaced.status], ["recorded", "implemented"]);
  assert.deepEqual(await status(), ["implemented", "found", null]);
  const cleared = await json<ImplementReport>(dir, "implement", OVERHEAT, "--clear");
  assert.deepEqual([cleared.code, cleared.value.outcome, cleared.value.status], [0, "cleared", "unimplemented"]);
  const after = entry(dir, "OVERHEAT-01")!;
  assert.deepEqual([after.sources, after.tests, after.implemented, after.entered!.via], [[], [], undefined, "cli"]);
  assert.deepEqual((await list(dir, "--status", "unimplemented")).requirements.map((r) => r.address), [OVERHEAT]);
  assert.equal((await clearImplementation(found, { address: OVERHEAT })).outcome, "unchanged");
});

test("implement is for confirmed rules: observed and disputed ones are refused with what to do instead", async () => {
  const dir = await project();
  const found = await resolveProject(dir);
  const cite = { code: [{ path: "src/combat/weapons.ts", lines: [14, 17] as [number, number], quote: QUOTE }] };
  const before = tree(dir);
  const observed = await markImplemented(found, { address: AUTOCANNON, ...cite });
  assert.match(observed.message!, /the rule is observed: .* confirm it first with `speckeeper confirm combat\.weapons#AUTOCANNON-01`/);
  assert.match((await clearImplementation(found, { address: HIT })).message!, /the rule is observed/);
  assert.match((await markImplemented(found, { address: "combat.weapons#NOPE-01", ...cite })).message!, /no rule \[NOPE-01\] in combat\.weapons/);
  assert.match((await markImplemented(found, { address: "combat.weapons", ...cite } as never)).message!, /address: must be a rule's address/);
  assert.deepEqual(tree(dir), before);

  // A confirmed rule that a run documented can be cited anew; its origin stays what it was.
  const laser = await markImplemented(found, { address: LASER, ...cite, tests: [TEST] });
  assert.deepEqual([laser.ok, laser.status], [true, "test-named"]);
  assert.deepEqual([entry(dir, "LASER-01")!.origin, entry(dir, "LASER-01")!.implemented!.by], ["document", "person"]);

  // Disputed: the code contradicts the rule, and that is a person's to settle.
  const file = evidenceOf(dir);
  file.rules["LASER-01"]!.dispute = { status: "open", kind: "changed", commit: "b".repeat(40), path: "src/combat/weapons.ts", hunk: "@@ -1 +1 @@\n-a\n+b\n", before: "x", after: "y", sources: [], tests: [], proposed: null, time: null };
  put(dir, { [SPEC]: fixtureText("drift/expected-disputed.md"), [EVIDENCE]: serializeEvidence(file) });
  const disputed = await markImplemented(found, { address: LASER, ...cite });
  assert.match(disputed.message!, /the rule is disputed: .*`speckeeper resolve combat\.weapons#LASER-01`/);
});

test("hostile references cannot reach outside the project, into ignored or excluded files, or through links", async () => {
  const outside = folder({ "secret.ts": "export const KEY = 1;\n" });
  const dir = await project();
  put(dir, {
    ".speckeeper/project.toml": `${PROJECT_TOML}exclude = ["src/combat/secret/**"]\n`,
    ".gitignore": ".speckeeper/local/\nignored.ts\n",
    "ignored.ts": "export const KEY = 1;\n",
    "src/combat/secret/k.ts": "export const KEY = 1;\n",
  });
  symlinkSync(join(outside, "secret.ts"), join(dir, "src/link.ts"));
  const found = await resolveProject(dir);
  await addRequirement(found, { document: "combat.weapons", prefix: "KEY", text: "A key opens the door.", examples: ["Given the key, the door opens."] });
  const before = readText(dir, EVIDENCE);
  for (const [path, why] of [
    ["../outside/secret.ts", /code\.0\.path: must not contain \.\./],
    [join(outside, "secret.ts"), /code\.0\.path: must be relative to the project root/],
    ["src/link.ts", /src\/link\.ts does not exist in the project, or is not a regular file/],
    ["ignored.ts", /ignored\.ts is ignored by Git and cannot be cited/],
    ["src/combat/secret/k.ts", /is excluded in project\.toml and cannot be cited/],
    [".speckeeper/project.toml", /is SpecKeeper's own state, not code/],
  ] as const) {
    const report = await markImplemented(found, { address: "combat.weapons#KEY-01", code: [{ path, lines: [1, 1], quote: "export const KEY = 1;" }] });
    assert.equal(report.ok, false, path);
    assert.match(report.message!, why);
  }
  const big = await markImplemented(found, { address: "combat.weapons#KEY-01", code: [{ path: "src/combat/weapons.ts", lines: [1, 1], quote: "x".repeat(5000) }] });
  assert.match(big.message!, /code\.0\.quote: must be at most 4000 characters/);
  assert.equal(readText(dir, EVIDENCE), before);
});

// ---------------------------------------------------------------------------
// The review model, and sync
// ---------------------------------------------------------------------------

test("the review model is what it was: agent-added, implemented and imported rules fit the schema the workspace checks", async () => {
  const dir = await project();
  const found = await resolveProject(dir);
  const plain = JSON.parse((await run(dir, "status", "--json")).out);
  await addRequirement(found, { document: "combat.weapons", prefix: "OVERHEAT", text: OVERHEAT_TEXT, examples: [OVERHEAT_EXAMPLE] }, { acting: AGENT });
  assert.equal((await markImplemented(found, { address: LASER, code: [{ path: "src/combat/weapons.ts", lines: [14, 17], quote: QUOTE }], tests: [TEST] })).ok, true);
  const model = JSON.parse((await run(dir, "status", "--json")).out);
  // Strict schemas: one unknown field anywhere, or an origin they do not list, and these throw.
  ReviewModelSchema.parse(model);
  ReviewSchema.parse(model);
  const keys = (value: object): string[] => Object.keys(value).sort();
  assert.deepEqual(keys(model), keys(plain));
  assert.deepEqual(keys(model.worthConfirming[0]), keys(plain.worthConfirming[0]));
  assert.deepEqual(keys(model.worthConfirming[0].evidence), ["commit", "model", "origin", "sources", "tests", "time"]);
  assert.deepEqual(model.totals.rules, { ...plain.totals.rules, confirmed: plain.totals.rules.confirmed + 1 });
});

/** Runs the CLI with model answers replayed from `file`. */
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
const answers = (...responses: unknown[]): string => join(folder({ "answers.json": JSON.stringify(responses) }), "answers.json");
const fixture = (path: string): string => join(PROJECT_ROOT, "fixtures", path);

test("sync does not dispute a requirement that is not implemented yet, and marks it implemented when the commit that builds it arrives", async () => {
  // Gate 2's starting point with LASER-01 confirmed, plus two requirements an agent and a person added ahead of the code.
  const dir = folder();
  cpSync(fixture("repo"), dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir);
  assert.equal((await run(dir, "init")).code, 0);
  assert.equal((await replay(fixture("document/response.json"), dir, "document", "src/combat", "--yes")).code, 0);
  assert.equal((await run(dir, "confirm", LASER)).code, 0);
  const found = await resolveProject(dir);
  await addRequirement(found, { document: "combat.weapons", prefix: "OVERHEAT", text: OVERHEAT_TEXT, examples: [OVERHEAT_EXAMPLE] }, { acting: AGENT });
  await addRequirement(found, { document: "combat.weapons", prefix: "SHIELD", text: "Shields absorb damage before health.", examples: ["Given 5 shield and a 10 damage hit, health drops by 5."] });
  commitAll(dir);
  assert.equal((await run(dir, "sync")).code, 0);

  // The laser change lands. A model that takes "the code does not do this" for "the code stopped doing this"
  // reports the unbuilt requirements as removed and changed, each with evidence that exists.
  git(dir, "apply", fixture("drift/change.patch"));
  commitAll(dir);
  const drift = JSON.parse(readFileSync(fixture("drift/response.json"), "utf8")).findings[0];
  const removed = { doc: "combat.weapons", rule: "OVERHEAT-01", kind: "behavior_removed", before: "Lasers fired without limit.", after: null, evidence: [{ path: "src/combat/weapons.ts", lines: [16, 16], quote: QUOTE }], tests: [], proposed: null };
  const changed = { ...drift, rule: "SHIELD-01", proposed: { text: "Damage is queued for the next tick.", example: "Given a hit on tick 1, health drops on tick 2." } };
  const first = JSON.parse((await replay(answers({ findings: [drift, removed, changed] }), dir, "sync", "--yes", "--json")).out) as SyncReport;
  const result = first.documents[0]!;
  // The rule that cites code is disputed, as ever. The two that cite none are left alone, with the reason.
  assert.deepEqual(result.disputed.map((d) => d.address), [LASER]);
  assert.deepEqual(result.leftAlone.map((l) => l.address), [OVERHEAT, "combat.weapons#SHIELD-01"]);
  assert.match(result.leftAlone[0]!.reason, /the requirement is not implemented yet: it cites no code, so this change cannot have removed its behavior/);
  assert.match(result.leftAlone[1]!.reason, /cannot have changed its behavior/);
  const spec = readText(dir, SPEC);
  assert.ok(spec.includes(`- [OVERHEAT-01] ${OVERHEAT_TEXT}\n`) && spec.includes("- [SHIELD-01] Shields absorb damage before health.\n") && spec.includes("- [LASER-01] {disputed} "), spec);
  assert.deepEqual((await loadRequirements(found, { filter: { status: ["unimplemented"] } })).requirements.map((r) => [r.address, r.label]), [[OVERHEAT, "confirmed"], ["combat.weapons#SHIELD-01", "confirmed"]]);
  commitAll(dir);

  // The commit that builds overheating arrives, and the model reports that the code does what the rule says,
  // citing lines that commit wrote. They become the rule's citation: implemented, by sync, at that commit.
  writeFileSync(join(dir, "src/combat/weapons.ts"), readText(dir, "src/combat/weapons.ts") + "\nexport const OVERHEAT_SHOTS = 5;\nexport const overheated = (shots: number): boolean => shots >= OVERHEAT_SHOTS;\n");
  const head = commitAll(dir);
  const total = readText(dir, "src/combat/weapons.ts").split("\n").length - 1;
  const built = { doc: "combat.weapons", rule: "OVERHEAT-01", kind: "behavior_unchanged", before: null, after: null, evidence: [{ path: "src/combat/weapons.ts", lines: [total, total], quote: "shots >= OVERHEAT_SHOTS" }], tests: [], proposed: null };
  // SHIELD-01 is said to hold as well, but with nothing cited: that marks nothing.
  const vague = { doc: "combat.weapons", rule: "SHIELD-01", kind: "behavior_unchanged", before: null, after: null, evidence: [], tests: [], proposed: null };
  const second = JSON.parse((await replay(answers({ findings: [built, vague] }), dir, "sync", "--yes", "--json")).out) as SyncReport;
  assert.deepEqual([second.documents[0]!.implemented, second.documents[0]!.unchanged, second.documents[0]!.disputed], [[OVERHEAT], ["combat.weapons#SHIELD-01"], []]);
  const recorded = entry(dir, "OVERHEAT-01")!;
  assert.deepEqual([recorded.commit, recorded.sources.length, recorded.implemented!.by, recorded.implemented!.commit, recorded.entered!.via, recorded.origin], [head, 1, "sync", head, "agent", "hand"]);
  const now = (await loadRequirements(found)).requirements;
  assert.deepEqual(now.filter((r) => r.documentId === "combat.weapons" && r.label === "confirmed").map((r) => [r.address, r.status]), [[OVERHEAT, "implemented"], ["combat.weapons#SHIELD-01", "unimplemented"]]);
  commitAll(dir);

  // Implemented, it is a rule like any other: code that contradicts it raises a dispute.
  writeFileSync(join(dir, "src/combat/weapons.ts"), readText(dir, "src/combat/weapons.ts").replace("shots >= OVERHEAT_SHOTS", "shots > OVERHEAT_SHOTS"));
  commitAll(dir);
  const regress = { doc: "combat.weapons", rule: "OVERHEAT-01", kind: "behavior_changed", before: "Five shots overheat.", after: "Six shots overheat.", evidence: [{ path: "src/combat/weapons.ts", lines: [total, total], quote: "shots > OVERHEAT_SHOTS" }], tests: [], proposed: { text: "A laser overheats after six shots in a row.", example: "Given six shots, a seventh does not fire." } };
  const third = JSON.parse((await replay(answers({ findings: [regress] }), dir, "sync", "--yes", "--json")).out) as SyncReport;
  assert.deepEqual(third.documents[0]!.disputed.map((d) => d.address), [OVERHEAT]);
  rmSync(join(dir, ".speckeeper/local"), { recursive: true, force: true });
});

test("REQ-07: a rule typed into the Markdown that cites no code is not disputed, and sync cites the change that builds it", async () => {
  const dir = folder();
  cpSync(fixture("repo"), dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir);
  assert.equal((await run(dir, "init")).code, 0);
  assert.equal((await replay(fixture("document/response.json"), dir, "document", "src/combat", "--yes")).code, 0);
  const typed = (id: string, text: string): string => `- [${id}] ${text}\n`;
  writeFileSync(join(dir, SPEC), readText(dir, SPEC).replace("## Requirements\n", `## Requirements\n${typed("OVERHEAT-01", OVERHEAT_TEXT)}`).replace("## Examples\n", `## Examples\n${typed("OVERHEAT-01", OVERHEAT_EXAMPLE)}`));
  assert.equal(entry(dir, "OVERHEAT-01"), undefined);
  commitAll(dir);
  assert.equal((await run(dir, "sync")).code, 0);

  git(dir, "apply", fixture("drift/change.patch"));
  commitAll(dir);
  const removed = { doc: "combat.weapons", rule: "OVERHEAT-01", kind: "behavior_removed", before: "Lasers fired without limit.", after: null, evidence: [{ path: "src/combat/weapons.ts", lines: [16, 16], quote: QUOTE }], tests: [], proposed: null };
  const first = JSON.parse((await replay(answers({ findings: [removed] }), dir, "sync", "--yes", "--json")).out) as SyncReport;
  assert.deepEqual([first.documents[0]!.disputed, first.documents[0]!.leftAlone.map((l) => l.address)], [[], [OVERHEAT]]);
  assert.ok(readText(dir, SPEC).includes(typed("OVERHEAT-01", OVERHEAT_TEXT)));
  // The other rules had no finding, so the checkpoint may stay; the range then covers both commits.
  commitAll(dir);

  writeFileSync(join(dir, "src/combat/weapons.ts"), readText(dir, "src/combat/weapons.ts") + "\nexport const OVERHEAT_SHOTS = 5;\nexport const overheated = (shots: number): boolean => shots >= OVERHEAT_SHOTS;\n");
  const head = commitAll(dir);
  const total = readText(dir, "src/combat/weapons.ts").split("\n").length - 1;
  const built = { doc: "combat.weapons", rule: "OVERHEAT-01", kind: "behavior_unchanged", before: null, after: null, evidence: [{ path: "src/combat/weapons.ts", lines: [total, total], quote: "shots >= OVERHEAT_SHOTS" }], tests: [], proposed: null };
  const second = JSON.parse((await replay(answers({ findings: [built] }), dir, "sync", "--yes", "--json")).out) as SyncReport;
  assert.deepEqual(second.documents[0]!.implemented, [OVERHEAT]);
  const recorded = entry(dir, "OVERHEAT-01")!;
  assert.deepEqual([recorded.origin, recorded.model, recorded.commit, recorded.sources.length, recorded.implemented!.by], ["hand", null, head, 1, "sync"]);
});

test("PRV-06: a quote that holds a secret the project redacts is refused and written nowhere", async () => {
  const secret = "canary-4711-abcdef";
  const key = ["-----BEGIN PRIVATE KEY-----", "MIICanaryCanaryCanary", "-----END PRIVATE KEY-----"];
  const dir = repository({ "src/a.js": [`export const token = "${secret}"; connect(token);`, "const pem = `", ...key, "`;", ""].join("\n"), ".speckeeper/project.toml": `schema = 1\nid = "game"\n[redact]\npatterns = ["canary-[0-9]+-[a-z]+"]\n`, ".gitignore": "" });
  const found = await resolveProject(dir);
  const { address } = await addRequirement(found, { document: "app.net", prefix: "NET", text: "The app connects.", examples: ["It connects at start."] });
  for (const [line, quote] of [[1, `token = "${secret}"`], [4, "MIICanaryCanaryCanary"]] as const) {
    const report = await markImplemented(found, { address: address!, code: [{ path: "src/a.js", lines: [line, line], quote }] });
    assert.deepEqual([report.ok, report.problems[0]?.kind], [false, "quote"]);
    assert.match(report.problems[0]!.reason, /holds a secret/);
    assert.ok(!JSON.stringify(report).includes(quote));
  }
  assert.equal((await markImplemented(found, { address: address!, code: [{ path: "src/a.js", lines: [1, 1], quote: "connect(token);" }] })).ok, true);
  for (const [path, text] of Object.entries(tree(dir))) if (path !== "src/a.js") assert.ok(!text.includes(secret) && !text.includes("MIICanary"), path);
});
