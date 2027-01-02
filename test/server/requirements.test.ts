/**
 * Requirements in the workspace: the list, adding, citing code, tags, copying
 * to another folder, session import and agent access. Every route is driven
 * with Fastify's inject on temporary Git projects, with a registry in a
 * temporary directory. Answers of a model are replayed from a file: none is
 * ever called.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { resolveProject } from "../../src/cli/project.ts";
import { TOOLS } from "../../src/mcp/index.ts";
import { REPLAY_VARIABLE } from "../../src/model/index.ts";
import { addRequirement } from "../../src/requirements/index.ts";
import { startServer } from "../../src/server/index.ts";
import { sessionCookieName } from "../../src/server/security.ts";
import { API, CSRF_HEADER, projectApi } from "../../src/server/shared/api.ts";
import {
  AddProjectResponseSchema,
  AddRequirementResponseSchema,
  AgentAccessResponseSchema,
  ApiErrorSchema,
  CheckCitationsResponseSchema,
  CopyResponseSchema,
  DocumentResponseSchema,
  FileListResponseSchema,
  FileResponseSchema,
  ImplementResponseSchema,
  InboxResponseSchema,
  ProjectListResponseSchema,
  ProjectSummarySchema,
  RequirementResponseSchema,
  RequirementsResponseSchema,
  RunListResponseSchema,
  RunResponseSchema,
  ServerEventSchema,
  SessionAnswerResponseSchema,
  SessionImportResponseSchema,
  TagResponseSchema,
} from "../../src/server/shared/model.ts";
import type { CopyResponse, ImplementResponse, RequirementsResponse, SessionImportResponse } from "../../src/server/shared/model.ts";
import { AUTOCANNON, HIT, LASER, PROJECT_TOML, SPEC, disputed, documented, fixtureText } from "../documented.ts";
import { PROJECT_ROOT } from "../helpers.ts";
import { commitAll, git, put, readText, run, tree } from "../temp.ts";
import { onCleanup, registryDir, secretOf, testApp } from "./helpers.ts";
import type { TestApp } from "./helpers.ts";

const SETUP = { ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" };
const CODE = "src/combat/weapons.ts";
const TESTS = "src/combat/weapons.test.ts";
const QUOTE = "target.health -= LASER_DAMAGE;";
const OVERHEAT = "combat.weapons#OVERHEAT-01";
const OVERHEAT_TEXT = "A laser overheats after five shots in a row.";
const OVERHEAT_EXAMPLE = "Given five laser shots on ticks 1 to 5, a sixth on tick 6 does not fire.";
const NOT_RUN = "implemented, test created (not run)";
const EXPORT = join(PROJECT_ROOT, "fixtures/session/session.jsonl");
const RESPONSE = join(PROJECT_ROOT, "test/data/session/response.json");

const scratch: string[] = [];
after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
/** A path that does not exist yet, inside a temporary directory of its own. */
function nowhere(name = "sequel"): string {
  const dir = mkdtempSync(join(tmpdir(), "speckeeper-dest-"));
  scratch.push(dir);
  return join(dir, name);
}

/** The fixture project, set up and committed: LASER-01 confirmed, two observed, all citing code and a named test. */
function project(more: Parameters<typeof documented>[0] = {}): string {
  const dir = documented({ content: fixtureText("document/expected-confirmed.md"), ...more, files: { ...SETUP, ...more.files } });
  commitAll(dir);
  return dir;
}

const cli = async <T>(dir: string, ...argv: string[]): Promise<T> => JSON.parse((await run(dir, ...argv, "--json")).out) as T;
const list = async (t: TestApp, query = ""): Promise<RequirementsResponse> => {
  const res = await t.get(`${API.requirements}${query}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return RequirementsResponseSchema.parse(res.body);
};
const one = async (t: TestApp, address: string) => RequirementResponseSchema.parse((await t.get(`${API.requirement}?address=${encodeURIComponent(address)}`)).body);
const add = async (t: TestApp, body: Record<string, unknown>) => AddRequirementResponseSchema.parse((await t.post(API.addRequirement, body)).body);
const implement = async (t: TestApp, body: Record<string, unknown>): Promise<ImplementResponse> => ImplementResponseSchema.parse((await t.post(API.implement, body)).body);
const runsOf = async (t: TestApp) => RunListResponseSchema.parse((await t.get(API.runs)).body);
const overheat = { document: "combat.weapons", prefix: "OVERHEAT", text: OVERHEAT_TEXT, examples: [OVERHEAT_EXAMPLE] };

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

test("UI-01: the requirements list is what `speckeeper requirements --json` prints, for the same filters", async () => {
  const dir = project();
  await run(dir, "add", "combat.weapons", "--prefix", "OVERHEAT", "--text", OVERHEAT_TEXT, "--example", OVERHEAT_EXAMPLE, "--tag", "feature=heat");
  await run(dir, "tag", LASER, "feature=lasers", "layer=sim");
  const t = testApp(dir);
  const cases: [string, string[]][] = [
    ["", []],
    ["?status=unimplemented", ["--status", "unimplemented"]],
    ["?status=test-named,stale&label=observed", ["--status", "test-named", "--status", "stale", "--label", "observed"]],
    ["?status=verified", ["--status", "test-named"]],
    ["?origin=hand&document=combat.weapons", ["--origin", "hand", "--document", "combat.weapons"]],
    ["?text=overheats+five", ["--text", "overheats five"]],
    ["?tag=feature%3Dlasers&tag=feature%3Dheat", ["--tag", "feature=lasers", "--tag", "feature=heat"]],
    ["?untagged=feature", ["--untagged", "feature"]],
    ["?document=nothing.here", ["--document", "nothing.here"]],
  ];
  for (const [query, flags] of cases) {
    const { filter: _, command: __, ok: ___, ...expected } = await cli<Record<string, unknown>>(dir, "requirements", ...flags);
    assert.deepEqual((await list(t, query)).model, expected, `the list for ${query || "no filter"}`);
  }
  const all = await list(t);
  assert.deepEqual([all.model.counts.total, all.model.counts.status, all.model.matched], [4, { "test-named": 3, unimplemented: 1 }, 4]);
  // Label and status are two fields, and the words for a status never say that a test passes (REV-05).
  assert.deepEqual(all.model.requirements.map((r) => [r.ruleId, r.label, r.status]), [["HIT-01", "observed", "test-named"], ["LASER-01", "confirmed", "test-named"], ["AUTOCANNON-01", "observed", "test-named"], ["OVERHEAT-01", "confirmed", "unimplemented"]]);
  assert.deepEqual(all.statuses.map((s) => [s.tag, s.phrase]), [["unimplemented", "not implemented"], ["implemented", "implemented, no test recorded"], ["test-named", NOT_RUN], ["stale", "citation stale"]]);
  assert.ok(!/pass/i.test(JSON.stringify(all.statuses.map((s) => s.phrase))));
  assert.deepEqual(all.links[OVERHEAT], { docKey: "combat.weapons", ruleKey: "OVERHEAT-01" });
  assert.deepEqual(all.documents.map((d) => [d.id, d.path, d.rules]), [["combat.weapons", SPEC, 4]]);

  // The board is `--group-by`, over what matched.
  const grouped = await cli<{ groupedBy: unknown }>(dir, "requirements", "--group-by", "feature", "--label", "confirmed");
  const board = await list(t, "?groupBy=feature&label=confirmed");
  assert.deepEqual(board.grouped, grouped.groupedBy);
  assert.deepEqual(board.grouped!.groups.map((g) => [g.value, g.rules, g.status]), [["heat", 1, { unimplemented: 1 }], ["lasers", 1, { "test-named": 1 }], [null, 0, {}]]);

  for (const bad of ["?label=nonsense", "?tag=feature", "?groupBy=Not%20A%20Key", "?untagged=%3D"]) {
    assert.equal((await t.get(`${API.requirements}${bad}`)).status, 400, bad);
  }
});

test("UI-07: status shows beside the label in the reader's rules, and in document, project and project-list totals", async () => {
  const dir = project();
  const t = testApp(dir);
  await add(t, overheat);
  const { document } = DocumentResponseSchema.parse((await t.get(`${API.document}?key=combat.weapons`)).body);
  assert.deepEqual(document.rules.map((r) => [r.id, r.label, r.implementation?.status, r.implementation?.phrase]), [
    ["HIT-01", "observed", "test-named", NOT_RUN],
    ["LASER-01", "confirmed", "test-named", NOT_RUN],
    ["AUTOCANNON-01", "observed", "test-named", NOT_RUN],
    ["OVERHEAT-01", "confirmed", "unimplemented", "not implemented"],
  ]);
  assert.deepEqual(document.statusCounts, { "test-named": 3, unimplemented: 1 });
  const laser = document.rules[1]!.implementation!;
  assert.deepEqual([laser.code.map((c) => [c.path, c.state]), laser.tests.map((x) => x.state), laser.origin], [[[CODE, "found"]], ["found"], "document"]);
  const summary = ProjectSummarySchema.parse((await t.get(API.project)).body);
  assert.deepEqual([summary.totals.status, summary.groups[0]!.documents[0]!.statusCounts], [{ "test-named": 3, unimplemented: 1 }, { "test-named": 3, unimplemented: 1 }]);
  const { projects } = ProjectListResponseSchema.parse((await t.get(API.projects)).body);
  assert.deepEqual(projects[0]!.totals!.status, { "test-named": 3, unimplemented: 1 });
  // The review model the inbox serves is still exactly `status --json`: status lives beside it, never inside.
  const inbox = InboxResponseSchema.parse((await t.get(API.inbox)).body);
  const { command: _, ok: __, ...review } = await cli<Record<string, unknown>>(dir, "status");
  assert.deepEqual(inbox.review, review);
  assert.ok(!JSON.stringify(inbox.review).includes("unimplemented"));
});

// ---------------------------------------------------------------------------
// Add
// ---------------------------------------------------------------------------

test("a requirement added in the workspace arrives confirmed and not implemented, through the function `speckeeper add` calls", async () => {
  const dir = project();
  const twin = project();
  const t = testApp(dir);
  const added = await add(t, { ...overheat, note: "asked for in review" });
  assert.deepEqual([added.ok, added.address, added.documentCreated, added.message, added.filesWritten], [true, OVERHEAT, false, null, [SPEC, ".speckeeper/evidence/combat.weapons.json"]]);
  // Byte for byte what the command line writes.
  await run(twin, "add", "combat.weapons", "--prefix", "OVERHEAT", "--text", OVERHEAT_TEXT, "--example", OVERHEAT_EXAMPLE);
  assert.equal(readText(dir, SPEC), readText(twin, SPEC));

  const unimplemented = await list(t, "?status=unimplemented");
  assert.deepEqual(unimplemented.model.requirements.map((r) => [r.address, r.label, r.status, r.origin, r.text, r.examples]), [[OVERHEAT, "confirmed", "unimplemented", "hand", OVERHEAT_TEXT, [OVERHEAT_EXAMPLE]]]);
  const detail = await one(t, OVERHEAT);
  assert.deepEqual([detail.requirement.entered?.via, detail.requirement.entered?.tool, detail.requirement.entered?.note, detail.requirement.codeState, detail.phrase], ["cli", "add", "asked for in review", null, "not implemented"]);
  assert.deepEqual(detail.rule?.runs?.map((r) => [r.command, r.change]), [["add", "added"]]);

  // Refusals are the action's own, in its words, and write nothing.
  const before = readText(dir, SPEC);
  assert.match((await add(t, overheat)).message!, /already has this rule, in the same words, as combat\.weapons#OVERHEAT-01/);
  assert.match((await add(t, { ...overheat, text: "Another rule.", examples: [] })).message!, /give at least one example/);
  assert.match((await add(t, { ...overheat, text: "Another rule.", id: "LASER-01", prefix: undefined })).message!, /LASER-01/);
  assert.match((await add(t, { ...overheat, document: "Not An ID" })).message!, /must be a document ID/);
  assert.equal(readText(dir, SPEC), before);

  // A document that does not exist is created where `speckeeper new` would put it.
  const created = await add(t, { document: "ui.hud", text: "The HUD shows health.", examples: ["Given 90 health, the HUD shows 90."], title: "HUD", paths: ["src/ui/**"], tags: { feature: ["hud"] } });
  assert.deepEqual([created.ok, created.address, created.documentCreated, created.path], [true, "ui.hud#HUD-01", true, "specs/ui/hud.md"]);
  assert.deepEqual((await one(t, "ui.hud#HUD-01")).requirement.tags, { feature: ["hud"] });
  assert.equal((await run(dir, "check")).code, 0);
  assert.equal(git(dir, "status", "--porcelain", "--", "src").trim(), "", "code is never touched");
});

// ---------------------------------------------------------------------------
// Cite code, name a test, clear
// ---------------------------------------------------------------------------

test("marking implemented checks every reference first: refused with the reason, then implemented, then verified, committed or not, and stale when the code changes", async () => {
  const dir = project();
  const t = testApp(dir);
  await add(t, overheat);
  const cite = { path: CODE, lines: [14, 17] as [number, number], quote: QUOTE };

  // A quote that is not in the lines, a range past the end, a path that is not there, a test that is not in its file.
  const wrong = await implement(t, { address: OVERHEAT, code: [{ ...cite, quote: "target.health -= 999;" }] });
  assert.deepEqual([wrong.ok, wrong.outcome, wrong.status, wrong.filesWritten], [false, "refused", null, []]);
  assert.deepEqual(wrong.problems, [{ reference: `${CODE}:14-17`, kind: "quote", reason: `the quote is not in ${CODE}: it must be text of the file, exact apart from indentation and line endings` }]);
  assert.match(wrong.message!, /a reference does not hold, so nothing was recorded/);
  assert.match((await implement(t, { address: OVERHEAT, code: [{ ...cite, lines: [2, 3] }] })).problems[0]!.reason, /the quote is not in lines 2-3 of src\/combat\/weapons\.ts; it is at lines 16-16/);
  assert.match((await implement(t, { address: OVERHEAT, code: [{ ...cite, lines: [400, 401] }] })).problems[0]!.reason, /has 29 lines, so lines 400-401 are not in it/);
  assert.equal((await implement(t, { address: OVERHEAT, code: [{ ...cite, path: "src/gone.ts" }] })).problems[0]!.kind, "path");
  assert.match((await implement(t, { address: OVERHEAT, code: [cite], tests: [{ path: TESTS, name: "no such test" }] })).problems[0]!.reason, /holds no test named "no such test"/);
  assert.equal((await one(t, OVERHEAT)).requirement.status, "unimplemented", "nothing was recorded");
  // The check alone says the same and records nothing.
  const checked = CheckCitationsResponseSchema.parse((await t.post(API.checkCitations, { code: [{ ...cite, quote: "nope nope" }], tests: [{ path: TESTS, name: "missed laser deals no damage" }] })).body);
  assert.deepEqual([checked.ok, checked.problems.map((p) => p.kind)], [false, ["quote"]]);
  const head = git(dir, "rev-parse", "HEAD").trim();
  assert.deepEqual(CheckCitationsResponseSchema.parse((await t.post(API.checkCitations, { code: [cite], tests: [] })).body), { ok: true, problems: [], commit: head });

  // Correct: implemented, and the code is committed.
  const done = await implement(t, { address: OVERHEAT, code: [cite] });
  assert.deepEqual([done.ok, done.outcome, done.status, done.phrase, done.codeState, done.filesWritten], [true, "recorded", "implemented", "implemented, no test recorded", { committed: true, commit: head }, [".speckeeper/evidence/combat.weapons.json"]]);
  let detail = await one(t, OVERHEAT);
  assert.deepEqual([detail.requirement.status, detail.requirement.codeState, detail.requirement.implemented?.by, detail.requirement.implemented?.tool, detail.requirement.implemented?.commit], ["implemented", "committed", "person", "implement", head]);
  // The cited lines come with the rule, as the reader shows them.
  assert.deepEqual([detail.rule?.evidence?.sources[0]?.excerpt?.startLine, detail.rule?.evidence?.sources[0]?.excerpt?.quoteLines, detail.rule?.implementation?.status], [14, [16], "implemented"]);
  assert.deepEqual(detail.actions.map((a) => [a.command, a.what]), [["implement", "cited"]]);

  // With a named test: test-named, in words that never say it passes.
  const tested = await implement(t, { address: OVERHEAT, tests: [{ path: TESTS, name: "missed laser deals no damage" }] });
  assert.deepEqual([tested.status, tested.phrase], ["test-named", NOT_RUN]);
  detail = await one(t, OVERHEAT);
  assert.deepEqual([detail.requirement.status, detail.phrase, detail.requirement.tests], ["test-named", NOT_RUN, [{ path: TESTS, name: "missed laser deals no damage", state: "found" }]]);
  assert.ok(!/\bpass/i.test(JSON.stringify([tested, detail.phrase, detail.requirement.notes])));

  // Code only in the working tree: said so, and no commit is claimed.
  put(dir, { "src/combat/heat.ts": "export const MAX_SHOTS = 5;\n" });
  const fresh = await implement(t, { address: OVERHEAT, code: [{ path: "src/combat/heat.ts", lines: [1, 1], quote: "export const MAX_SHOTS = 5;" }] });
  assert.deepEqual([fresh.status, fresh.codeState], ["test-named", { committed: false, commit: null }]);
  detail = await one(t, OVERHEAT);
  assert.deepEqual([detail.requirement.codeState, detail.requirement.implemented?.commit, detail.requirement.commit], ["working-tree", null, "unknown"]);

  // The cited code changes: stale, with what is wrong, in the list, the detail and the reader, with nothing rewritten.
  put(dir, { "src/combat/heat.ts": "export const MAX_SHOTS = 6;\n" });
  detail = await one(t, OVERHEAT);
  assert.deepEqual([detail.requirement.status, detail.requirement.code[0]!.state, detail.requirement.notes], ["stale", "missing", ["src/combat/heat.ts:1-1 no longer holds the cited quote"]]);
  assert.deepEqual((await list(t, "?status=stale")).model.requirements.map((r) => r.address), [OVERHEAT]);
  const reader = DocumentResponseSchema.parse((await t.get(`${API.document}?key=combat.weapons`)).body).document;
  assert.deepEqual([reader.statusCounts, reader.rules.at(-1)!.implementation!.status], [{ "test-named": 3, stale: 1 }, "stale"]);
  // A quote that only moved is still implemented, and says where it is now.
  put(dir, { "src/combat/heat.ts": "// How many shots before it overheats.\nexport const MAX_SHOTS = 5;\n" });
  detail = await one(t, OVERHEAT);
  assert.deepEqual([detail.requirement.status, detail.requirement.code[0]!.state, detail.requirement.code[0]!.now], ["test-named", "moved", [2, 2]]);

  // Clearing takes the citation back.
  const cleared = ImplementResponseSchema.parse((await t.post(API.clearImplementation, { address: OVERHEAT })).body);
  assert.deepEqual([cleared.ok, cleared.outcome, cleared.status], [true, "cleared", "unimplemented"]);
  detail = await one(t, OVERHEAT);
  assert.deepEqual([detail.requirement.status, detail.requirement.code, detail.requirement.tests], ["unimplemented", [], []]);
  assert.deepEqual(detail.actions.map((a) => a.what), ["cleared", "cited", "cited", "cited"]);

  // Only a confirmed rule can be marked: an observed one is refused in the action's own words.
  assert.match((await implement(t, { address: HIT, code: [cite] })).message!, /the rule is observed/);
  assert.match((await implement(t, { address: "combat.weapons#NOPE-01", code: [cite] })).message!, /no rule \[NOPE-01\]/);
  assert.equal((await t.get(`${API.requirement}?address=combat.weapons%23NOPE-01`)).status, 404);
  assert.equal(readText(dir, SPEC).includes("OVERHEAT-01"), true);
  assert.equal(git(dir, "status", "--porcelain", "--", CODE).trim(), "", "citing never edits code");
});

// ---------------------------------------------------------------------------
// Files to cite
// ---------------------------------------------------------------------------

test("PRV-01, PRV-05: only the project's own readable files can be listed, read or cited, and what is in them stays text", async () => {
  const hostile = `export const A = 1; // </pre><script>alert(1)</script><img src=x onerror=alert(2)>`;
  const dir = project({
    files: {
      ".speckeeper/project.toml": `${PROJECT_TOML}exclude = ["secrets/**"]\n`,
      ".gitignore": ".speckeeper/local/\nignored.ts\n",
      "secrets/key.ts": "export const KEY = 'canary';\n",
      "ignored.ts": "export const IGNORED = 'canary';\n",
      "src/hostile.ts": `${hostile}\n`,
      "src/image.bin": new Uint8Array([0, 1, 2, 3]) as unknown as string,
    },
  });
  const outside = join(dir, "..", "outside-secret.txt");
  writeFileSync(outside, "canary\n");
  onCleanup(() => rmSync(outside, { force: true }));
  put(dir, { "src/new.ts": "export const NEW = 1;\n" });
  const t = testApp(dir);

  const files = FileListResponseSchema.parse((await t.get(API.files)).body);
  assert.deepEqual([files.files, files.git], [[".gitignore", "src/combat/weapons.test.ts", CODE, "src/hostile.ts", "src/image.bin", "src/new.ts"], true]);
  assert.deepEqual(FileListResponseSchema.parse((await t.get(`${API.files}?q=weapons`)).body).files, ["src/combat/weapons.test.ts", CODE]);
  assert.deepEqual(FileListResponseSchema.parse((await t.get(`${API.files}?q=combat&limit=1`)).body), { files: ["src/combat/weapons.test.ts"], total: 2, git: true });

  const read = async (path: string) => t.get(`${API.file}?path=${encodeURIComponent(path)}`);
  const file = FileResponseSchema.parse((await read(CODE)).body);
  assert.deepEqual([file.lines.length, file.lines[15], file.total, file.truncated, file.state], [29, "  target.health -= LASER_DAMAGE;", 29, false, "clean"]);
  assert.equal(FileResponseSchema.parse((await read("src/new.ts")).body).state, "untracked");

  const refused: [string, RegExp][] = [
    ["../outside-secret.txt", /must not contain|outside|\.\./],
    [outside, /relative|absolute/],
    ["src/../../outside-secret.txt", /must not contain|outside|\.\./],
    [".speckeeper/project.toml", /SpecKeeper's own state|\.speckeeper/],
    [".git/config", /\.git/],
    ["secrets/key.ts", /excluded in project\.toml/],
    ["ignored.ts", /ignored by Git/],
    ["src/image.bin", /binary/],
    ["src/nowhere.ts", /does not exist/],
  ];
  for (const [path, why] of refused) {
    const res = await read(path);
    assert.ok(res.status === 400 || res.status === 404, `${path}: ${res.status}`);
    assert.match(ApiErrorSchema.parse(res.body).error.message, why, path);
    assert.ok(!JSON.stringify(res.body).includes("canary"), path);
    // Citing it is refused for the same reason, and so is checking it.
    const cited = await t.post(API.implement, { address: LASER, code: [{ path, lines: [1, 1], quote: "canary" }] });
    assert.ok(cited.status === 200 ? ImplementResponseSchema.parse(cited.body).outcome === "refused" : cited.status === 400, path);
    const checked = await t.post(API.checkCitations, { code: [{ path, lines: [1, 1], quote: "canary" }], tests: [] });
    assert.ok(checked.status === 400 || CheckCitationsResponseSchema.parse(checked.body).problems[0]?.kind === "path", path);
    assert.ok(!JSON.stringify([cited.body, checked.body]).includes("'canary'"), path);
  }
  assert.equal((await t.get(API.file)).status, 400);

  // Markup in a source line, a rule and an example travels as plain strings in JSON and as text nodes: nothing to execute.
  const raw = await t.app.inject({ method: "GET", url: t.url(`${API.file}?path=src/hostile.ts`), headers: t.page });
  assert.match(String(raw.headers["content-type"]), /^application\/json/);
  assert.equal(FileResponseSchema.parse(raw.json()).lines[0], hostile);
  const script = `Shows <script>alert(1)</script> and <img src=x onerror=alert(2)> as text.`;
  const added = await add(t, { document: "combat.weapons", prefix: "XSS", text: script, examples: [`Given "<b onmouseover=alert(3)>", it is shown as typed.`] });
  assert.equal(added.ok, true, added.message ?? "");
  const cited = await implement(t, { address: added.address, code: [{ path: "src/hostile.ts", lines: [1, 1], quote: hostile }] });
  assert.equal(cited.status, "implemented", cited.message ?? "");
  const detail = await one(t, added.address!);
  assert.deepEqual([detail.requirement.text, detail.requirement.code[0]!.quote, detail.rule?.evidence?.sources[0]?.excerpt?.lines], [script, hostile, [hostile]]);
  const kinds = new Set<string>();
  JSON.stringify(detail.rule?.rich, (key, value) => (key === "t" && typeof value === "string" ? (kinds.add(value), value) : value));
  assert.deepEqual([...kinds].filter((k) => !["p", "text", "raw"].includes(k)), []);
});

// ---------------------------------------------------------------------------
// Live: a change made by another process
// ---------------------------------------------------------------------------

test("UI-01: a requirement another process adds and marks implemented reaches an open page through the event stream", async () => {
  const dir = project();
  const server = await startServer({ projectRoot: dir, registryDir: registryDir(), port: 0, webRoot: null, pollMs: 40, chooseFolder: null });
  onCleanup(server.close);
  const cookie = `${sessionCookieName(server.port)}=${secretOf(server)}`;
  const get = (route: string): Promise<unknown> =>
    new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port: server.port, path: projectApi(server.projectId!, route), headers: { cookie } }, (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (c: string) => (body += c)).on("end", () => resolve(JSON.parse(body)));
      }).on("error", reject).end();
    });
  const child = (...args: string[]): Promise<void> =>
    new Promise((resolve, reject) => execFile(process.execPath, [join(PROJECT_ROOT, "bin/speckeeper.js"), ...args], { cwd: dir, env: { ...process.env, SPECKEEPER_HOME: registryDir() } }, (error, _out, err) => (error ? reject(new Error(err)) : resolve())));

  const seen: string[] = [];
  let step = 0;
  const req = request({ host: "127.0.0.1", port: server.port, path: projectApi(server.projectId!, API.events), headers: { cookie } }, (res) => {
    res.setEncoding("utf8");
    let buffer = "";
    res.on("data", (chunk: string) => {
      buffer += chunk;
      for (let i = buffer.indexOf("\n\n"); i >= 0; i = buffer.indexOf("\n\n")) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, i))?.[1];
        buffer = buffer.slice(i + 2);
        if (!data) continue;
        const event = ServerEventSchema.parse(JSON.parse(data));
        if (event.type === "run") seen.push(`run:${event.run.command}:${event.run.outcome}`);
        else if (event.type === "hello" || event.type === "specs-changed") seen.push(event.type);
        // One step at a time, each in a process of its own, as an agent's MCP server or a terminal is.
        if (event.type === "hello" && step === 0) {
          step = 1;
          void child("add", "combat.weapons", "--prefix", "OVERHEAT", "--text", OVERHEAT_TEXT, "--example", OVERHEAT_EXAMPLE).then(() =>
            child("implement", OVERHEAT, "--code", `${CODE}:14-17`, "--quote", QUOTE, "--test", `${TESTS}::missed laser deals no damage`),
          ).then(() => (step = 2), (e) => (seen.push(`failed: ${String(e)}`), (step = 2)));
        }
      }
    });
  });
  req.end();
  const arrived = (): boolean => step === 2 && seen.includes("run:implement:succeeded") && seen.filter((s) => s === "specs-changed").length >= 2;
  for (let i = 0; i < 800 && !arrived(); i += 1) await new Promise((r) => setTimeout(r, 25));
  req.destroy();
  assert.ok(arrived(), `events seen: ${seen.join(", ")}`);
  assert.ok(seen.includes("run:add:succeeded") && seen.includes("run:implement:succeeded"), seen.join(", "));
  // What the page then reads is what the other process wrote.
  const listed = RequirementsResponseSchema.parse(await get(`${API.requirements}?document=combat.weapons&text=overheats`));
  assert.deepEqual(listed.model.requirements.map((r) => [r.address, r.label, r.status]), [[OVERHEAT, "confirmed", "test-named"]]);
  assert.deepEqual(RunListResponseSchema.parse(await get(API.runs)).commands, ["add", "implement"]);
});

test("the revision moves when a cited file changes, so a page shows stale without being asked", async () => {
  const dir = project();
  const t = testApp(dir);
  const before = (await list(t)).revision;
  assert.equal((await list(t)).revision, before, "reading changes nothing");
  writeFileSync(join(dir, CODE), readText(dir, CODE).replace(QUOTE, "target.health -= 2 * LASER_DAMAGE;"));
  const after = await list(t);
  assert.notEqual(after.revision, before);
  assert.deepEqual(after.model.counts.status, { stale: 1, "test-named": 2 });
  assert.deepEqual(ProjectSummarySchema.parse((await t.get(API.project)).body).totals.status, { stale: 1, "test-named": 2 });
  // A file nobody cites is not part of it.
  put(dir, { "src/other.ts": "export const OTHER = 1;\n" });
  assert.equal((await list(t)).revision, after.revision);
});

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

test("tags are set from the workspace through `speckeeper tag`'s function, and filter and group the list", async () => {
  const dir = project({ files: { ".speckeeper/project.toml": `${PROJECT_TOML}\n[tags.feature]\ndescription = "What a player would call it"\nvalues = ["lasers", "ballistics"]\n` } });
  const t = testApp(dir);
  const tag = async (body: Record<string, unknown>) => TagResponseSchema.parse((await t.post(API.tagRequirements, body)).body);
  const tagged = await tag({ targets: [LASER], set: { feature: ["lasers"], layer: ["sim"] } });
  assert.deepEqual([tagged.ok, tagged.results, tagged.filesWritten], [true, [{ target: LASER, outcome: "tagged", tags: { feature: ["lasers"], layer: ["sim"] }, message: null }], [SPEC]]);
  assert.match(tagged.notes.join(" "), /layer is not a tag declared in project\.toml/);
  assert.equal((await tag({ targets: ["combat.weapons"], set: { feature: ["ballistics"] } })).ok, true);
  // A value the project does not list is refused, in the action's words, and nothing is written.
  const before = readText(dir, SPEC);
  const refused = await tag({ targets: [HIT], set: { feature: ["lazers"] } });
  assert.deepEqual([refused.ok, refused.filesWritten], [false, []]);
  assert.match(refused.message!, /"lazers" is not a value of feature in project\.toml; it lists lasers, ballistics/);
  assert.equal(readText(dir, SPEC), before);

  const all = await list(t, "?groupBy=feature");
  assert.deepEqual(all.model.requirements.map((r) => [r.ruleId, r.tags]), [["HIT-01", { feature: ["ballistics"] }], ["LASER-01", { feature: ["lasers"], layer: ["sim"] }], ["AUTOCANNON-01", { feature: ["ballistics"] }]]);
  assert.deepEqual(all.model.dimensions.map((d) => [d.key, d.declared, d.description, d.tagged, d.untagged]), [["feature", true, "What a player would call it", 3, 0], ["layer", false, null, 1, 2]]);
  assert.deepEqual(all.grouped!.groups.map((g) => [g.value, g.declared, g.rules, g.label]), [["lasers", true, 1, { confirmed: 1 }], ["ballistics", true, 2, { observed: 2 }], [null, false, 0, {}]]);
  assert.deepEqual((await list(t, "?tag=feature%3Dballistics")).model.requirements.map((r) => r.ruleId), ["HIT-01", "AUTOCANNON-01"]);
  assert.deepEqual((await list(t, "?untagged=layer")).model.requirements.map((r) => r.ruleId), ["HIT-01", "AUTOCANNON-01"]);
  // The reader's rule carries the same tags, for its chips.
  const { document } = DocumentResponseSchema.parse((await t.get(`${API.document}?key=combat.weapons`)).body);
  assert.deepEqual(document.rules.map((r) => r.implementation?.tags), [{ feature: ["ballistics"] }, { feature: ["lasers"], layer: ["sim"] }, { feature: ["ballistics"] }]);
  assert.deepEqual((await one(t, LASER)).actions.map((a) => [a.command, a.what]), [["tag", "tagged"]]);
  assert.equal((await run(dir, "check")).code, 0);
});

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

test("copy shows what would happen before anything is written, then copies into a new folder that opens with every rule confirmed and not implemented", async () => {
  const dir = project();
  const t = testApp(dir);
  const dest = nowhere();
  const sourceBefore = tree(dir);
  const copy = async (route: string, body: Record<string, unknown>): Promise<CopyResponse> => {
    const res = await t.post(route, body);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return CopyResponseSchema.parse(res.body);
  };

  const preview = await copy(API.copyPreview, { to: dest });
  assert.deepEqual([preview.ok, preview.outcome, preview.destination.exists, preview.destination.git, preview.destination.initialized, preview.destination.initFiles, preview.destination.tracked], [true, "dry-run", false, false, true, [".speckeeper/project.toml", ".gitignore"], null]);
  assert.deepEqual(preview.documents, [{ id: "combat.weapons", from: SPEC, to: SPEC, state: "copied", reason: null, rules: [HIT, LASER, AUTOCANNON], wasObserved: [HIT, AUTOCANNON] }]);
  assert.deepEqual([preview.held, preview.disputedInSource, preview.filesWritten], [[], 0, []]);
  assert.equal(existsSync(dest), false, "a preview creates nothing");
  assert.deepEqual(tree(dir), sourceBefore);

  // Without Git around the destination it cannot be undone, so it is only made when that is accepted.
  const declined = await copy(API.copy, { to: dest });
  assert.deepEqual([declined.ok, declined.outcome], [false, "declined"]);
  assert.equal(existsSync(dest), false);
  const copied = await copy(API.copy, { to: dest, acceptNoUndo: true });
  assert.deepEqual([copied.ok, copied.outcome, copied.destination.initialized, copied.documents.map((d) => d.state), copied.filesWritten], [true, "copied", true, ["copied"], [SPEC, ".speckeeper/evidence/combat.weapons.json"]]);
  assert.deepEqual(tree(dir), sourceBefore, "the source is only read");
  assert.ok(!JSON.stringify(tree(dest)).includes("target.health"), "no evidence travels");

  // Added to the project list and opened: all confirmed, none implemented, each marked as imported.
  const added = AddProjectResponseSchema.parse((await t.post(API.addProject, { path: dest })).body);
  const there = RequirementsResponseSchema.parse((await t.get(projectApi(added.id, API.requirements))).body);
  assert.deepEqual(there.model.requirements.map((r) => [r.address, r.label, r.status, r.origin, r.entered?.from?.label]), [
    [HIT, "confirmed", "unimplemented", "import", "observed"],
    [LASER, "confirmed", "unimplemented", "import", "confirmed"],
    [AUTOCANNON, "confirmed", "unimplemented", "import", "observed"],
  ]);
  assert.deepEqual(RunListResponseSchema.parse((await t.get(projectApi(added.id, API.runs))).body).commands, ["copy"]);
  assert.deepEqual((await list(t, "?origin=import")).model.requirements, [], "nothing changed in the source");

  // Again: the document is there already. Skipped, with the reason, and nothing overwritten. The folder is known as tracked.
  const destBefore = tree(dest);
  const again = await copy(API.copyPreview, { to: dest });
  assert.deepEqual([again.ok, again.outcome, again.destination.tracked, again.destination.exists, again.documents[0]!.state], [false, "refused", added.id, true, "skipped"]);
  assert.match(again.documents[0]!.reason!, /the destination already has a document with the ID combat\.weapons, at specs\/combat\/weapons\.md/);
  assert.equal((await copy(API.copy, { to: dest, acceptNoUndo: true })).outcome, "refused");
  assert.deepEqual(Object.fromEntries(Object.entries(tree(dest)).filter(([p]) => !p.startsWith(".speckeeper/local/"))), Object.fromEntries(Object.entries(destBefore).filter(([p]) => !p.startsWith(".speckeeper/local/"))));

  // Destinations that make no sense are refused whole, in the action's words.
  for (const [to, why] of [[dir, /the destination is the project itself/], [join(dir, "inner"), /is inside the project being copied/], [join(dest, "specs"), /is inside the project at/]] as const) {
    const refused = await copy(API.copyPreview, { to });
    assert.deepEqual([refused.ok, refused.outcome], [false, "refused"], to);
    assert.match(refused.message!, why);
  }
  assert.equal((await t.post(API.copyPreview, { to: "relative/folder" })).status, 400);
  assert.equal((await t.post(API.copy, { to: "relative/folder" })).status, 400);
});

test("copy holds a disputed rule back unless a side is chosen: as written, or as the dispute proposes", async () => {
  const dir = disputed();
  put(dir, SETUP);
  commitAll(dir);
  const t = testApp(dir);
  const copy = async (to: string, side?: string): Promise<CopyResponse> => CopyResponseSchema.parse((await t.post(API.copy, { to, acceptNoUndo: true, ...(side === undefined ? {} : { disputed: side }) })).body);

  const preview = CopyResponseSchema.parse((await t.post(API.copyPreview, { to: nowhere() })).body);
  assert.deepEqual([preview.disputedInSource, preview.held.map((h) => h.address), preview.documents[0]!.rules], [1, [LASER], [HIT, AUTOCANNON]]);
  assert.match(preview.held[0]!.reason, /it is disputed in the source/);

  const held = nowhere("held");
  const first = await copy(held);
  assert.deepEqual([first.outcome, first.held.map((h) => h.address), first.replaced], ["copied", [LASER], []]);
  assert.ok(!readText(held, SPEC).includes("LASER-01"));

  const written = nowhere("written");
  const second = await copy(written, "as-written");
  assert.deepEqual([second.held, second.replaced, second.documents[0]!.rules], [[], [], [HIT, LASER, AUTOCANNON]]);
  assert.match(readText(written, SPEC), /- \[LASER-01\] A laser hit applies its damage on the tick it is fired\./);

  const proposed = nowhere("proposed");
  const third = await copy(proposed, "proposed");
  assert.deepEqual([third.held, third.replaced], [[], [{ from: LASER, to: "combat.weapons#LASER-02" }]]);
  assert.match(readText(proposed, SPEC), /- \[LASER-02\] /);
  for (const dest of [held, written, proposed]) assert.ok(!readText(dest, SPEC).includes("{disputed}") && !readText(dest, SPEC).includes("{observed}"), dest);
  assert.equal((await t.post(API.copyPreview, { to: nowhere(), disputed: "both" })).status, 400);
});

// ---------------------------------------------------------------------------
// Session import
// ---------------------------------------------------------------------------

/** A page listening to the project, as far as the server can tell: everything it is sent is kept. */
async function listen(t: TestApp): Promise<string[]> {
  const sent: string[] = [];
  const opened = await t.host.open(t.id);
  opened.streams.add({ write: (chunk: string) => (sent.push(chunk), true), end: () => undefined } as unknown as ServerResponse);
  await opened.watchRuns().ready;
  return sent;
}
const records = (dir: string): string => readdirSync(join(dir, ".speckeeper/local/runs")).map((n) => readFileSync(join(dir, ".speckeeper/local/runs", n), "utf8")).join("\n");
const SAID = ["A valid laser hit applies damage on the firing tick.", "Autocannon rounds travel over time."];
/** Words of the session that are in no rule: where they turn up, session text has leaked. */
const ONLY_SAID = ["Replace the proposal", "every projectile travels", "The beam must disappear", "valid laser hit"];

test("CAP, PRV-04: a session import shows the match and what would be sent, waits for approval, and gives its result once; no session text reaches a run record or an event", async () => {
  const dir = documented();
  commitAll(dir);
  const t = testApp(dir, { env: { ...process.env, [REPLAY_VARIABLE]: RESPONSE } });
  const sent = await listen(t);
  const before = readText(dir, SPEC);

  const started = SessionImportResponseSchema.parse((await t.post(API.importSession, { file: EXPORT, allowDirty: true })).body);
  assert.deepEqual([started.waiting, started.result, started.run?.command, started.run?.outcome, started.preview?.approval], [true, null, "session", "running", "pending"]);
  const { plan } = started as SessionImportResponse & { plan: NonNullable<SessionImportResponse["plan"]> };
  assert.deepEqual([plan.import.session, plan.import.events, plan.import.byActor, plan.rules, plan.sent], ["weapons", 3, { user: 2, assistant: 1, tool: 0 }, [HIT, LASER, AUTOCANNON], ["e1", "e2", "e3"]]);
  // The commit that wrote the code the rules cite, not the one that added the specs.
  assert.deepEqual([plan.match.commits.length, plan.match.commits[0]!.id, plan.match.commits[0]!.files], [1, git(dir, "rev-list", "--max-parents=0", "HEAD").trim(), [TESTS, CODE]]);
  assert.ok(plan.match.commits[0]!.basis.length > 0 && plan.match.commits[0]!.basis.every((b) => b !== ""), "the basis of the match is said");
  assert.equal(readText(dir, SPEC), before, "nothing is written before the answer");
  for (const words of ONLY_SAID) assert.ok(!JSON.stringify(started).includes(words), `the plan quotes the session: ${words}`);

  const answered = await t.post(API.answerSession, { id: started.run!.id, approve: true });
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  const { result } = SessionAnswerResponseSchema.parse(answered.body);
  assert.deepEqual([result.ok, result.outcome, result.runId], [true, "written", started.run!.id]);
  assert.deepEqual(result.confirmed.map((c) => [c.address, c.event, c.bytes, c.quote]), [[LASER, "e3", [22, 74], SAID[0]], [AUTOCANNON, "e3", [75, 110], SAID[1]]]);
  assert.deepEqual(result.cancelled.map((c) => [c.address, c.event]), [[LASER, "e1"]]);
  assert.equal(readText(dir, SPEC), fixtureText("session/expected.md"), "byte for byte the fixture");

  // The run is in Activity like any other, and holds none of what was said. Neither does anything an open page was sent.
  const record = RunResponseSchema.parse((await t.get(`${API.run}?id=${started.run!.id}`)).body);
  assert.deepEqual([record.run.command, record.run.outcome, record.run.preview?.approval], ["session", "succeeded", "approved"]);
  assert.ok(sent.some((s) => s.includes('"command":"session"')), "the run was announced");
  for (const words of ONLY_SAID) {
    assert.ok(!records(dir).includes(words), `a run record quotes the session: ${words}`);
    assert.ok(!sent.join("").includes(words), `an event quotes the session: ${words}`);
    assert.ok(!JSON.stringify([record, (await runsOf(t)).runs, (await t.get(`${API.requirement}?address=${encodeURIComponent(LASER)}`)).body, (await list(t)).model]).includes(words), `another response quotes the session: ${words}`);
  }
  assert.ok(!readText(dir, ".speckeeper/evidence/combat.weapons.json").includes("valid laser hit"), "committed evidence holds offsets, not words");

  // The result was the answer to one request: it is not given again.
  const twice = await t.post(API.answerSession, { id: started.run!.id, approve: true });
  assert.equal(twice.status, 409);
  assert.match(ApiErrorSchema.parse(twice.body).error.message, /its result has been given already/);

  // The rule shows the citation, available while the session is stored here, and unavailable after purge (PRV-04).
  let laser = (await one(t, LASER)).requirement;
  assert.deepEqual([laser.label, laser.sessions], ["confirmed", [{ session: "weapons", event: "e3", bytes: [22, 74], use: "confirmation", state: "available", reason: null }]]);
  const revision = (await list(t)).revision;
  assert.equal((await run(dir, "purge", "--yes")).code, 0);
  laser = (await one(t, LASER)).requirement;
  assert.deepEqual([laser.label, laser.sessions[0]!.state], ["confirmed", "unavailable"]);
  assert.match(laser.sessions[0]!.reason!, /not stored on this machine/);
  assert.notEqual((await list(t)).revision, revision, "an open page is told");
  assert.deepEqual((await runsOf(t)).commands, [], "purge removed the records");
});

test("a session import that is declined sends nothing; one that cannot be read or matches no commit ends without a run", async () => {
  const dir = documented();
  commitAll(dir);
  const t = testApp(dir, { env: { ...process.env, [REPLAY_VARIABLE]: RESPONSE } });
  const before = readText(dir, SPEC);
  const start = async (body: Record<string, unknown>) => SessionImportResponseSchema.parse((await t.post(API.importSession, body)).body);

  const started = await start({ file: EXPORT, allowDirty: true });
  const { result } = SessionAnswerResponseSchema.parse((await t.post(API.answerSession, { id: started.run!.id, approve: false })).body);
  assert.deepEqual([result.outcome, result.confirmed, result.filesWritten], ["declined", [], []]);
  assert.equal(readText(dir, SPEC), before);
  assert.equal(RunResponseSchema.parse((await t.get(`${API.run}?id=${started.run!.id}`)).body).run.preview?.approval, "declined");

  // A dry run asks the same way and keeps nothing.
  const dry = await start({ file: EXPORT, allowDirty: true, dryRun: true });
  const tried = SessionAnswerResponseSchema.parse((await t.post(API.answerSession, { id: dry.run!.id, approve: true })).body).result;
  assert.deepEqual([tried.outcome, tried.confirmed.map((c) => c.address), tried.filesWritten], ["dry-run", [LASER, AUTOCANNON], []]);
  assert.match(tried.diff, /\[LASER-01\]/);
  assert.equal(readText(dir, SPEC), before);

  // Not an export: said with the lines, and no run exists.
  put(dir, { "notes.txt": "not json\n" });
  const runsBefore = (await runsOf(t)).runs.length;
  const invalid = await start({ file: "notes.txt" });
  assert.deepEqual([invalid.waiting, invalid.run, invalid.result?.outcome, invalid.result?.runId], [false, null, "invalid-export", null]);
  assert.ok(invalid.result!.diagnostics.length > 0);
  // No commit belongs to it.
  const unrelated = join(dir, "other.jsonl");
  writeFileSync(unrelated, JSON.stringify({ session_id: "other", event_id: "e1", sequence: 1, actor: "user", text: "Make the menu blue.", time: "2001-01-01T00:00:00Z" }) + "\n");
  const lost = await start({ file: unrelated });
  assert.deepEqual([lost.waiting, lost.run, lost.result?.outcome], [false, null, "no-match"]);
  assert.ok(lost.result!.reason !== null);
  assert.equal((await runsOf(t)).runs.length, runsBefore, "neither left a run");

  // A file that is not there, and a commit that is not one, are the person's to correct.
  const missing = await t.post(API.importSession, { file: join(dir, "nowhere.jsonl") });
  assert.equal(missing.status, 400);
  assert.match(ApiErrorSchema.parse(missing.body).error.message, /there is no such file/);
  assert.equal((await t.post(API.importSession, { file: EXPORT, commit: "no-such-branch" })).status, 400);
  assert.equal((await t.post(API.answerSession, { id: "20260101T000000000Z-aaaaaa", approve: true })).status, 404);

  const chosen = await t.post(API.chooseFile, {});
  assert.deepEqual(chosen.body, { ok: true, result: "unsupported", path: null, message: "This system has no file dialog the workspace can open. Type or paste the file's path." });
});

// ---------------------------------------------------------------------------
// Activity and agent access
// ---------------------------------------------------------------------------

test("UI-05: the activity view offers the commands that have runs, the new ones included; agent access shows the real command and the runs made through MCP", async () => {
  const dir = project();
  const t = testApp(dir);
  assert.deepEqual((await runsOf(t)).commands, []);
  await add(t, overheat);
  await implement(t, { address: OVERHEAT, code: [{ path: CODE, lines: [14, 17], quote: QUOTE }] });
  const found = await resolveProject(dir);
  const agent = await addRequirement(found, { document: "combat.weapons", prefix: "COOL", text: "A laser cools down after ten idle ticks.", examples: ["Given ten idle ticks, the laser fires again."] }, { acting: { via: "agent", tool: "mcp.add_requirement", client: "claude-code 9.9" } });
  assert.equal(agent.ok, true);
  await run(dir, "confirm", HIT);
  assert.deepEqual((await runsOf(t)).commands, ["add", "confirm", "implement", "mcp.add_requirement"]);
  const filtered = RunListResponseSchema.parse((await t.get(`${API.runs}?command=mcp.add_requirement`)).body);
  assert.deepEqual(filtered.runs.map((r) => r.command), ["mcp.add_requirement"]);

  const access = AgentAccessResponseSchema.parse((await t.get(API.agentAccess)).body);
  const bin = join(PROJECT_ROOT, "bin/speckeeper.js");
  // First the form for every folder (the server is multi-project), then the one that pins this project.
  assert.equal(access.userCommand, `claude mcp add --scope user speckeeper -- node ${bin} mcp`);
  assert.equal(access.command, `claude mcp add speckeeper -- node ${bin} mcp --project ${dir}`);
  assert.deepEqual([access.server, access.projectDir, access.problem], [{ command: "node", args: [bin, "mcp"], projectArgs: ["--project", dir] }, dir, null]);
  assert.ok(access.tools.some((x) => x.name === "list_projects" && !x.writes), "the tool that lists the projects is described too");
  // Every tool the MCP server offers, and which of them write: the page describes the server as it is.
  assert.deepEqual(access.tools.map((x) => x.name), TOOLS.map((x) => x.name));
  assert.deepEqual(access.tools.filter((x) => x.writes).map((x) => x.name), ["add_requirement", "tag_requirements", "mark_implemented", "answer_slice", "write_document", "add_requirements", "move_requirements", "remove_document", "record_decisions", "record_domain", "adopt_edits", "add_project"]);
  assert.ok(access.tools.some((x) => x.name === "list_requirements" && !x.writes));
  assert.ok(access.cannot.length > 0 && access.cannot.every((c) => /^No tool /.test(c)));
  assert.deepEqual(access.runs.map((r) => [r.command, r.outcome]), [["mcp.add_requirement", "succeeded"]]);
  // What the agent added is in the same list the person sees, marked as the agent's.
  const added = (await list(t, "?origin=agent")).model.requirements;
  assert.deepEqual(added.map((r) => [r.address, r.label, r.status, r.entered?.tool, r.entered?.client]), [["combat.weapons#COOL-01", "confirmed", "unimplemented", "mcp.add_requirement", "claude-code 9.9"]]);
  // Reading it registered nothing anywhere.
  assert.equal(existsSync(join(dir, ".mcp.json")), false);
});

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------

test("PRV-05: every new mutation fails from another origin, without the CSRF token or the session, and changes nothing", async () => {
  const dir = project();
  const t = testApp(dir, { env: { ...process.env, [REPLAY_VARIABLE]: RESPONSE } });
  const dest = nowhere();
  const before = tree(dir);
  const requests: [string, unknown][] = [
    [API.addRequirement, overheat],
    [API.implement, { address: LASER, code: [{ path: CODE, lines: [14, 17], quote: QUOTE }] }],
    [API.checkCitations, { code: [{ path: CODE, lines: [14, 17], quote: QUOTE }], tests: [] }],
    [API.clearImplementation, { address: LASER }],
    [API.tagRequirements, { targets: [LASER], set: { feature: ["lasers"] } }],
    [API.copyPreview, { to: dest }],
    [API.copy, { to: dest, acceptNoUndo: true }],
    [API.importSession, { file: EXPORT }],
    [API.answerSession, { id: "20260101T000000000Z-aaaaaa", approve: true }],
    [API.chooseFile, {}],
  ];
  for (const [url, body] of requests) {
    const refused = async (name: string, headers: Record<string, string | undefined>, code: number): Promise<void> => {
      const res = await t.post(url, body, headers);
      assert.equal(res.status, code, `${url}: ${name}`);
      assert.equal(ApiErrorSchema.parse(res.body).ok, false);
    };
    await refused("cross-origin", { origin: "http://evil.example" }, 403);
    await refused("another local port", { origin: "http://127.0.0.1:9999" }, 403);
    await refused("no origin", { origin: undefined }, 403);
    await refused("cross-site fetch", { "sec-fetch-site": "cross-site" }, 403);
    await refused("no CSRF token", { [CSRF_HEADER]: undefined }, 403);
    await refused("wrong CSRF token", { [CSRF_HEADER]: "nope" }, 403);
    await refused("a form post", { "content-type": "application/x-www-form-urlencoded" }, 403);
    await refused("no session", { cookie: undefined }, 401);
    await refused("a rebound DNS name", { host: "evil.example:4747", origin: "http://evil.example:4747" }, 403);
    assert.equal((await t.post(url, { nonsense: true })).status, 400, `${url}: a body of another shape`);
  }
  assert.deepEqual(tree(dir), before);
  assert.equal(existsSync(dest), false);
  // The reads are a signed-in page's alone, and only of a tracked project.
  for (const route of [API.requirements, `${API.requirement}?address=${encodeURIComponent(LASER)}`, API.files, `${API.file}?path=${CODE}`, API.agentAccess]) {
    assert.equal((await t.app.inject({ method: "GET", url: t.url(route), headers: { host: t.page["host"]! } })).statusCode, 401, route);
    assert.equal((await t.app.inject({ method: "GET", url: t.url(route), headers: { ...t.page, origin: "http://evil.example" } })).statusCode, 403, route);
    assert.equal((await t.app.inject({ method: "GET", url: projectApi("aaaaaaaaaaaa", route), headers: t.page })).statusCode, 404, route);
  }
});
