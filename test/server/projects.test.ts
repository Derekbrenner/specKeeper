/**
 * The workspace as an application over several projects: the registry, the
 * project list, adding and removing a project, and starting `document` with
 * its preview approved in the page (UI-08). Every registry here lives in a
 * temporary directory.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { REPLAY_VARIABLE } from "../../src/model/index.ts";
import { projectAt } from "../../src/server/command.ts";
import { startServer } from "../../src/server/index.ts";
import { cleanPath } from "../../src/projects/track.ts";
import { systemTerminal } from "../../src/server/projects.ts";
import { REGISTRY_ENV, RegistryError, openRegistry, registryDir as defaultRegistryDir } from "../../src/server/registry.ts";
import { sessionCookieName } from "../../src/server/security.ts";
import { API, CSRF_HEADER, projectApi } from "../../src/server/shared/api.ts";
import {
  AddProjectResponseSchema,
  ApiErrorSchema,
  ApproveRunResponseSchema,
  CancelRunResponseSchema,
  ChooseFolderResponseSchema,
  InboxResponseSchema,
  InspectProjectResponseSchema,
  PlanResponseSchema,
  ProjectListResponseSchema,
  ProjectSummarySchema,
  RemoveProjectResponseSchema,
  RunListResponseSchema,
  RunResponseSchema,
  ServerEventSchema,
  SessionSchema,
  StartRunResponseSchema,
} from "../../src/server/shared/model.ts";
import type { InspectProjectResponse, ProjectListResponse, RunResponse, StartRunResponse } from "../../src/server/shared/model.ts";
import { acquireLock } from "../../src/write/index.ts";
import { LASER, SPEC, documented, fixtureText } from "../documented.ts";
import { FakeClaude } from "../fake-claude.ts";
import { PROJECT_ROOT, spec } from "../helpers.ts";
import { commitAll, folder, git, put, readText, repository, tree } from "../temp.ts";
import { onCleanup, project, registryDir, testApp, testHost, secretOf } from "./helpers.ts";
import type { TestHost } from "./helpers.ts";

const RESPONSE = join(PROJECT_ROOT, "fixtures/document/response.json");
const REPLAY = { [REPLAY_VARIABLE]: RESPONSE };
const EVIDENCE = ".speckeeper/evidence/combat.weapons.json";

/** A copy of fixtures/repo, committed in a temporary Git repository. Paths are resolved, as the registry holds them. */
function fixtureRepository(): string {
  const dir = realpathSync(folder());
  cpSync(join(PROJECT_ROOT, "fixtures/repo"), dir, { recursive: true });
  git(dir, "init", "-q");
  commitAll(dir);
  return dir;
}

const real = (dir: string): string => realpathSync(dir);
const get = async (t: TestHost, url: string): Promise<{ status: number; body: unknown }> => {
  const res = await t.app.inject({ method: "GET", url, headers: t.page });
  return { status: res.statusCode, body: res.json() };
};
const listed = async (t: TestHost): Promise<ProjectListResponse> => ProjectListResponseSchema.parse((await get(t, API.projects)).body);
const inspect = async (t: TestHost, path: string): Promise<InspectProjectResponse> => {
  const { status, body } = await t.post(API.inspectProject, { path });
  assert.equal(status, 200, JSON.stringify(body));
  return InspectProjectResponseSchema.parse(body);
};
const add = async (t: TestHost, path: string): Promise<string> => {
  const { status, body } = await t.post(API.addProject, { path });
  assert.equal(status, 200, JSON.stringify(body));
  return AddProjectResponseSchema.parse(body).id;
};
const message = (body: unknown): string => ApiErrorSchema.parse(body).error.message;
const withoutLocal = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/local/")));

/** The fixture repository, added through the app as a person would: `init` has run. */
async function tracked(options: Parameters<typeof testHost>[0] = { env: REPLAY }): Promise<{ t: TestHost; dir: string; id: string; at: (route: string) => string }> {
  const t = testHost(options);
  const dir = fixtureRepository();
  const id = await add(t, dir);
  return { t, dir, id, at: (route) => projectApi(id, route) };
}

/** A start that recorded a run, which `document` always does; only a sync with nothing new records none. */
type Started = StartRunResponse & { run: NonNullable<StartRunResponse["run"]> };
const startedOf = (body: unknown): Started => {
  const started = StartRunResponseSchema.parse(body);
  assert.ok(started.run !== null);
  return { ...started, run: started.run };
};
const start = async (t: TestHost, id: string, body: Record<string, unknown> = {}): Promise<Started> => {
  const res = await t.post(projectApi(id, API.startRun), { command: "document", paths: ["src/combat"], ...body });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return startedOf(res.body);
};
const runOf = async (t: TestHost, id: string, run: string): Promise<RunResponse> => RunResponseSchema.parse((await get(t, projectApi(id, `${API.run}?id=${run}`))).body);
const ended = async (t: TestHost, id: string, run: string): Promise<RunResponse> => {
  for (let i = 0; i < 400; i += 1) {
    const now = await runOf(t, id, run);
    if (now.run.outcome !== "running") return now;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the run did not end");
};

// --- The registry -----------------------------------------------------------------

test("the registry persists what is tracked, in a file outside every project", () => {
  const dir = registryDir();
  const first = openRegistry(dir, () => new Date("2026-01-02T03:04:05.000Z"));
  assert.deepEqual(first.list(), []);
  assert.equal(existsSync(first.file), false, "nothing is written until something is tracked");
  const a = first.add("/tmp/projects/My Game");
  const b = first.add("/tmp/projects/other", "Other one");
  assert.match(a.id, /^[a-z0-9]{12}$/);
  assert.notEqual(a.id, b.id);
  assert.deepEqual(a, { id: a.id, path: "/tmp/projects/My Game", name: "My Game", addedAt: "2026-01-02T03:04:05.000Z", lastOpenedAt: null });
  assert.equal(first.add("/tmp/projects/My Game").id, a.id, "a folder is tracked once");
  assert.throws(() => first.add("relative/path"), RegistryError);

  // Another process sees the same list, and its changes are seen here.
  const second = openRegistry(dir, () => new Date("2026-02-03T04:05:06.000Z"));
  assert.deepEqual(second.list(), first.list());
  assert.deepEqual(JSON.parse(readFileSync(first.file, "utf8")), { schema: 1, projects: [a, b] });
  second.opened(a.id);
  assert.equal(first.get(a.id)!.lastOpenedAt, "2026-02-03T04:05:06.000Z");
  assert.equal(second.byPath("/tmp/projects/other")!.name, "Other one");
  assert.equal(second.remove(b.id), true);
  assert.equal(second.remove(b.id), false);
  assert.deepEqual(first.list().map((p) => p.id), [a.id]);
  assert.equal(first.get(b.id), null);
  assert.deepEqual(readdirSync(dir), ["projects.json"], "no temporary file is left behind");
});

test("a registry that cannot be read is set aside, never deleted, and a newer one is left alone", () => {
  for (const damaged of ["{ not json", JSON.stringify({ schema: 1, projects: [{ id: "x", path: "relative" }] }), JSON.stringify(["a list"]), ""]) {
    const dir = registryDir();
    writeFileSync(join(dir, "projects.json"), damaged);
    const registry = openRegistry(dir, () => new Date("2026-01-02T03:04:05.000Z"));
    assert.deepEqual(registry.list(), [], damaged);
    const aside = registry.setAside();
    assert.equal(aside, join(dir, "projects.unreadable-2026-01-02T030405000Z.json"));
    assert.equal(readFileSync(aside!, "utf8"), damaged, "the damaged file is kept as it was");
    assert.equal(existsSync(registry.file), false);
    // And the registry works from there.
    const entry = registry.add("/tmp/projects/game");
    assert.deepEqual(openRegistry(dir).list(), [entry]);
  }

  const dir = registryDir();
  const newer = JSON.stringify({ schema: 2, projects: [], somethingNew: true });
  writeFileSync(join(dir, "projects.json"), newer);
  const registry = openRegistry(dir);
  assert.throws(() => registry.list(), /newer SpecKeeper/);
  assert.throws(() => registry.add("/tmp/projects/game"), /newer SpecKeeper/);
  assert.equal(readFileSync(registry.file, "utf8"), newer);

  // Two entries for one folder, or with one ID: the first stands.
  const twice = registryDir();
  const entry = { id: "aaaaaaaaaaaa", path: "/tmp/a", name: "a", addedAt: "2026-01-02T03:04:05.000Z", lastOpenedAt: null };
  writeFileSync(join(twice, "projects.json"), JSON.stringify({ schema: 1, projects: [entry, { ...entry, path: "/tmp/b" }, { ...entry, id: "bbbbbbbbbbbb" }] }));
  assert.deepEqual(openRegistry(twice).list(), [entry]);
});

test("the registry's place follows the platform, SPECKEEPER_HOME replaces it, and a test can never reach the real one", () => {
  assert.equal(defaultRegistryDir({ HOME: "/Users/me" }, "darwin"), "/Users/me/Library/Application Support/SpecKeeper");
  assert.equal(defaultRegistryDir({ HOME: "/home/me" }, "linux"), "/home/me/.config/speckeeper");
  assert.equal(defaultRegistryDir({ HOME: "/home/me", XDG_CONFIG_HOME: "/cfg" }, "linux"), "/cfg/speckeeper");
  assert.equal(defaultRegistryDir({ HOME: "/home/me", [REGISTRY_ENV]: "/somewhere/else" }, "darwin"), "/somewhere/else");
  assert.throws(() => defaultRegistryDir({ [REGISTRY_ENV]: "relative" }, "darwin"), /absolute/);
  // `node --test` marks every test process; the default location is refused there.
  assert.ok(process.env["NODE_TEST_CONTEXT"] !== undefined);
  assert.throws(() => defaultRegistryDir(), /never used under test/);
  assert.throws(() => defaultRegistryDir({ HOME: "/Users/me", NODE_TEST_CONTEXT: "child-v8" }, "darwin"), /never used under test/);
});

// --- Scoping ----------------------------------------------------------------------

const A = { "specs/a.md": spec({ id: "alpha.doc", body: "## Requirements\n- [A-01] Only in project A.\n" }) };
const B = { "specs/b.md": spec({ id: "beta.doc", body: "## Requirements\n- [B-01] {observed} Only in project B.\n" }) };

test("every route of a project answers for that project alone, and for nothing that is not tracked", async () => {
  const t = testHost();
  const a = t.registry.add(real(project(A)));
  const b = t.registry.add(real(documented()));
  const at = (id: string, route: string): Promise<{ status: number; body: unknown }> => get(t, projectApi(id, route));

  const summaryA = ProjectSummarySchema.parse((await at(a.id, API.project)).body);
  const summaryB = ProjectSummarySchema.parse((await at(b.id, API.project)).body);
  assert.deepEqual([summaryA.project.root, summaryA.order], [a.path, ["alpha.doc"]]);
  assert.deepEqual([summaryB.project.root, summaryB.order], [b.path, ["combat.weapons"]]);
  assert.equal((await at(a.id, `${API.document}?key=alpha.doc`)).status, 200);
  assert.equal((await at(b.id, `${API.document}?key=alpha.doc`)).status, 404, "A's document is not in B");
  assert.equal((await at(a.id, `${API.document}?key=combat.weapons`)).status, 404, "B's document is not in A");
  assert.equal(((await at(a.id, `${API.search}?q=project`)).body as { total: number }).total, 1);
  assert.equal(((await at(a.id, `${API.search}?q=laser`)).body as { total: number }).total, 0);
  assert.deepEqual(((await at(a.id, API.documents)).body as { documents: { key: string }[] }).documents.map((d) => d.key), ["alpha.doc"]);

  // The inbox, a decision in it, and the run it leaves are B's alone.
  assert.equal(InboxResponseSchema.parse((await at(a.id, API.inbox)).body).items.length, 0);
  assert.equal(InboxResponseSchema.parse((await at(b.id, API.inbox)).body).items[0]!.address, LASER);
  const wrong = await t.post(projectApi(a.id, API.confirm), { targets: [{ address: LASER }] });
  assert.equal((wrong.body as { results: { outcome: string }[] }).results[0]!.outcome, "refused", "B's rule cannot be confirmed through A");
  assert.equal(readText(b.path, SPEC), fixtureText("document/expected.md"));
  assert.equal((await t.post(projectApi(b.id, API.confirm), { targets: [{ address: LASER }] })).status, 200);
  assert.equal(readText(b.path, SPEC), fixtureText("document/expected-confirmed.md"));
  const runsB = RunListResponseSchema.parse((await at(b.id, API.runs)).body).runs;
  assert.deepEqual(runsB.map((r) => r.command), ["confirm"]);
  assert.deepEqual(RunListResponseSchema.parse((await at(a.id, API.runs)).body).runs, []);
  assert.equal((await at(a.id, `${API.run}?id=${runsB[0]!.id}`)).status, 404, "B's run is not in A");
  assert.equal((await t.post(projectApi(a.id, API.cancelRun), { id: runsB[0]!.id })).status, 404);
  assert.equal(((await at(a.id, `${API.ruleRuns}?address=${encodeURIComponent(LASER)}`)).body as { runs: unknown[] }).runs.length, 0);
  assert.equal(((await at(b.id, `${API.ruleRuns}?address=${encodeURIComponent(LASER)}`)).body as { runs: unknown[] }).runs.length, 1);
  assert.equal(existsSync(join(a.path, ".speckeeper")), false, "nothing was written into A");

  // Anything that is not a tracked project's ID fails, whatever it looks like.
  const routes = [API.project, API.documents, `${API.document}?key=alpha.doc`, `${API.search}?q=a`, API.inbox, API.runs, `${API.run}?id=${runsB[0]!.id}`, `${API.ruleRuns}?address=a%23B-01`, API.events, API.plan, API.syncStatus, API.automaticSync];
  for (const id of ["000000000000", "nope", a.id.toUpperCase(), encodeURIComponent(a.path), "..%2F..", `${a.id}%2F..%2F${b.id}`, "%2e%2e"]) {
    for (const route of routes) {
      const res = await t.app.inject({ method: "GET", url: `/api/p/${id}${route.slice(4)}`, headers: t.page });
      assert.equal(res.statusCode, 404, `${id} ${route}`);
      assert.equal(ApiErrorSchema.parse(res.json()).error.kind, "not-found");
    }
    for (const route of [API.confirm, API.edit, API.reject, API.resolve, API.reviewMode, API.cancelRun, API.startRun, API.approveRun, API.pickFolders, API.setUp, API.automaticSync]) {
      const res = await t.post(`/api/p/${id}${route.slice(4)}`, {});
      assert.ok([400, 404].includes(res.status), `${id} ${route}: ${res.status}`);
    }
  }
  // No route of a project is served without one.
  for (const route of routes) assert.equal((await get(t, route)).status, 404, route);

  // A project that is removed is gone from every route at once; its files stay.
  const before = tree(b.path);
  assert.deepEqual(RemoveProjectResponseSchema.parse((await t.post(API.removeProject, { id: b.id })).body), { ok: true, removed: true });
  assert.equal((await at(b.id, API.project)).status, 404);
  assert.equal((await at(b.id, API.inbox)).status, 404);
  assert.deepEqual(tree(b.path), before, "removing a project touches nothing in its folder");
  assert.deepEqual((await listed(t)).projects.map((p) => p.id), [a.id]);
  assert.deepEqual(RemoveProjectResponseSchema.parse((await t.post(API.removeProject, { id: b.id })).body), { ok: true, removed: false });
});

test("each page hears of its own project only", async () => {
  const dirA = project(A);
  const dirB = project(B);
  const dir = registryDir();
  const b = openRegistry(dir).add(real(dirB));
  const server = await startServer({ projectRoot: dirA, registryDir: dir, port: 0, webRoot: null, pollMs: 40 });
  onCleanup(server.close);
  const cookie = `${sessionCookieName(server.port)}=${secretOf(server)}`;
  const { request } = await import("node:http");
  const listen = (id: string): { events: string[]; hello: Promise<void>; close: () => void } => {
    const events: string[] = [];
    let said: (() => void) | null = null;
    const hello = new Promise<void>((resolve) => (said = resolve));
    const req = request({ host: "127.0.0.1", port: server.port, path: projectApi(id, API.events), headers: { cookie } }, (res) => {
      res.setEncoding("utf8");
      let buffer = "";
      res.on("data", (chunk: string) => {
        buffer += chunk;
        for (let i = buffer.indexOf("\n\n"); i >= 0; i = buffer.indexOf("\n\n")) {
          const data = /^data: (.*)$/m.exec(buffer.slice(0, i))?.[1];
          buffer = buffer.slice(i + 2);
          if (!data) continue;
          events.push(ServerEventSchema.parse(JSON.parse(data)).type);
          if (events.length === 1) said?.();
        }
      });
    });
    req.end();
    onCleanup(() => void req.destroy());
    return { events, hello, close: () => req.destroy() };
  };
  const pageA = listen(server.projectId!);
  const pageB = listen(b.id);
  await Promise.all([pageA.hello, pageB.hello]);
  await new Promise((r) => setTimeout(r, 150));
  writeFileSync(join(dirB, "specs/b.md"), spec({ id: "beta.doc", body: "## Requirements\n- [B-01] Edited.\n- [B-02] Added.\n" }));
  for (let i = 0; i < 100 && pageB.events.length < 2; i += 1) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(pageB.events, ["hello", "specs-changed"]);
  assert.deepEqual(pageA.events, ["hello"], "a change in B is not told to a page on A");
  pageA.close();
  pageB.close();
});

test("a tracked folder that has moved or gone is listed as missing, answers nothing, and can be removed", async () => {
  const t = testHost();
  const dir = real(project(A));
  const { id } = t.registry.add(dir);
  assert.equal((await listed(t)).projects[0]!.state, "ok");
  assert.equal((await get(t, projectApi(id, API.project))).status, 200);

  const moved = `${dir}-moved`;
  renameSync(dir, moved);
  onCleanup(() => rmSync(moved, { recursive: true, force: true }));
  const { projects } = await listed(t);
  assert.deepEqual([projects[0]!.state, projects[0]!.path, projects[0]!.totals, projects[0]!.git], ["missing", dir, null, null]);
  assert.match(projects[0]!.problem!, /not there any more/);
  for (const route of [API.project, API.inbox, API.runs, API.plan, API.events]) {
    const res = await get(t, projectApi(id, route));
    assert.equal(res.status, 404, route);
    assert.match(message(res.body), /not there any more/);
  }
  assert.equal((await t.post(projectApi(id, API.startRun), { command: "document", paths: [] })).status, 404);
  // A file where the folder was is no project either.
  writeFileSync(dir, "now a file");
  onCleanup(() => rmSync(dir, { force: true }));
  assert.equal((await listed(t)).projects[0]!.state, "missing");
  assert.equal(RemoveProjectResponseSchema.parse((await t.post(API.removeProject, { id })).body).removed, true);
  assert.deepEqual((await listed(t)).projects, []);
  assert.equal(readFileSync(dir, "utf8"), "now a file");
});

test("the project list says what is in each project, and says so when the registry was damaged", async () => {
  const dir = registryDir();
  writeFileSync(join(dir, "projects.json"), "{ damaged");
  const t = testHost({ registryDir: dir, chooseFolder: async () => ({ result: "cancelled", path: null, message: null }) });
  const empty = await listed(t);
  assert.deepEqual(empty.projects, []);
  assert.equal(empty.registry, join(dir, "projects.json"));
  assert.match(empty.setAside!, /projects\.unreadable-/);
  assert.equal(empty.folderDialog, true);

  const withRules = t.registry.add(real(documented()));
  const plain = t.registry.add(real(project(A)));
  await t.post(projectApi(withRules.id, API.confirm), { targets: [{ address: LASER }] });
  const { projects } = await listed(t);
  const [first, second] = projects;
  assert.deepEqual(projects.map((p) => p.id), [withRules.id, plain.id]);
  assert.deepEqual(
    { name: first!.name, path: first!.path, state: first!.state, git: first!.git, configured: first!.configured, specRoot: first!.specRoot, inbox: first!.inbox, running: first!.running },
    { name: basename(withRules.path), path: withRules.path, state: "ok", git: true, configured: false, specRoot: "specs", inbox: 1, running: null },
  );
  assert.deepEqual([first!.totals!.documents, first!.totals!.rules], [1, { confirmed: 1, observed: 2, disputed: 0, superseded: 0, retired: 0, unknown: 0 }]);
  // Implementation status is a second set of totals beside the labels: the fixture's rules all cite code and a named test.
  assert.deepEqual([first!.totals!.status, first!.totals!.statuses.map((s) => s.tag)], [{ "test-named": 3 }, ["unimplemented", "implemented", "test-named", "stale"]]);
  assert.deepEqual([first!.lastRun!.command, first!.lastRun!.outcome], ["confirm", "succeeded"]);
  assert.deepEqual([second!.git, second!.totals!.rules.confirmed, second!.lastRun, second!.inbox], [false, 1, null, 0]);
});

// --- Adding a project -------------------------------------------------------------

test("a folder is checked before it is tracked, and each reason not to is said", async () => {
  const t = testHost();
  const repo = fixtureRepository();
  const problem = async (path: string): Promise<[string, InspectProjectResponse]> => {
    const found = await inspect(t, path);
    assert.equal(found.ok, false, path);
    // What cannot be inspected cannot be added either.
    const refused = await t.post(API.addProject, { path });
    assert.ok(refused.status >= 400 && refused.status < 500, `${path}: ${refused.status}`);
    return [found.problem!.code, found];
  };

  assert.equal((await problem("relative/folder"))[0], "not-absolute");
  assert.equal((await problem("."))[0], "not-absolute");
  assert.equal((await problem(join(repo, "nowhere")))[0], "not-found");
  assert.equal((await problem(join(repo, "src/combat/weapons.ts")))[0], "not-a-directory");
  assert.equal((await problem(join(repo, "src/combat/weapons.ts/below")))[0], "not-found");
  assert.equal((await problem("/"))[0], "too-broad");
  assert.equal((await problem(homedir()))[0], "too-broad");
  assert.equal((await problem("~"))[0], "too-broad");
  assert.deepEqual(t.registry.list(), [], "nothing was tracked by asking");
  assert.equal(existsSync(join(repo, ".speckeeper")), false, "and nothing was written");

  if (process.getuid?.() !== 0) {
    const locked = real(folder({ "a.txt": "x" }));
    chmodSync(locked, 0o000);
    onCleanup(() => chmodSync(locked, 0o700));
    assert.equal((await problem(locked))[0], "unreadable");
    chmodSync(locked, 0o500);
    assert.equal((await problem(locked))[0], "unreadable", "a folder that cannot be written to cannot be set up");
  }

  // Already tracked: by its path, however it is written.
  const id = await add(t, repo);
  for (const path of [repo, `${repo}/`, ` "${repo}" `, `file://${repo}`, join(repo, "src", "..")]) {
    const [code, found] = await problem(path);
    assert.deepEqual([code, found.problem!.projectId, found.path], ["already-tracked", id, repo], path);
  }
  const link = join(real(folder()), "link");
  symlinkSync(repo, link);
  assert.equal((await problem(link))[0], "already-tracked", "a link to a tracked folder is that folder");

  // Inside a project: its files belong to the project around it.
  const [inside, found] = await problem(join(repo, "src/combat"));
  assert.deepEqual([inside, found.problem!.suggestion], ["inside-project", repo]);
  const bare = real(project(A));
  t.registry.add(bare);
  mkdirSync(join(bare, "packages/tool"), { recursive: true });
  const [nested, nestedFound] = await problem(join(bare, "packages/tool"));
  assert.deepEqual([nested, nestedFound.problem!.suggestion], ["inside-project", bare]);
  // Unless it is a repository of its own, which is then a project of its own.
  git(join(bare, "packages/tool"), "init", "-q");
  const own = await inspect(t, join(bare, "packages/tool"));
  assert.equal(own.ok, true);
  assert.match(own.notes.join("\n"), /repository of its own/);
  // A folder around a tracked one can be tracked too, and is told.
  const parent = real(folder());
  const child = join(parent, "child");
  mkdirSync(child);
  git(child, "init", "-q");
  await add(t, child);
  const around = await inspect(t, parent);
  assert.equal(around.ok, true);
  assert.match(around.notes.join("\n"), /already tracked, is inside this folder/);

  // A project.toml that cannot be used stops it, with the reason.
  const broken = real(folder({ ".speckeeper/project.toml": "schema = 1\nid = 7\n" }));
  const [code, invalid] = await problem(broken);
  assert.deepEqual([code, invalid.configured], ["invalid-config", true]);
  assert.match(invalid.problem!.message, /project\.toml/);
  assert.equal((await t.post(API.inspectProject, { path: "" })).status, 400);
  assert.equal((await t.post(API.inspectProject, {})).status, 400);
});

test("inspecting says what tracking would write before anything is written; adding runs init and writes just that", async () => {
  const t = testHost();
  const repo = fixtureRepository();
  const head = git(repo, "rev-parse", "HEAD").trim();
  const before = tree(repo);

  const found = await inspect(t, repo);
  assert.deepEqual(found, { ok: true, path: repo, name: basename(repo), problem: null, git: true, configured: false, specRoot: "specs", specFiles: 0, wouldWrite: [".speckeeper/project.toml", ".gitignore"], claudeCode: null, repository: null, notes: [] });
  assert.deepEqual(tree(repo), before, "inspecting writes nothing");
  assert.deepEqual(t.registry.list(), []);

  const added = AddProjectResponseSchema.parse((await t.post(API.addProject, { path: `${repo}/` })).body);
  assert.deepEqual({ ...added, id: null }, { ok: true, id: null, path: repo, name: basename(repo), created: true, filesWritten: [".speckeeper/project.toml", ".gitignore"], warnings: [], claudeCode: null, repository: null });
  assert.deepEqual(t.registry.list().map((p) => [p.id, p.path]), [[added.id, repo]]);
  const after = tree(repo);
  assert.deepEqual(Object.keys(after).filter((p) => !(p in before)).sort(), [".gitignore", ".speckeeper/project.toml"]);
  assert.match(after[".speckeeper/project.toml"]!, /^schema = 1\nid = "/m);
  assert.equal(after[".gitignore"], ".speckeeper/local/\n");
  for (const path of Object.keys(before)) assert.equal(after[path], before[path], `${path} is as it was`);
  // Never a commit, never anything staged.
  assert.equal(git(repo, "rev-parse", "HEAD").trim(), head);
  assert.equal(git(repo, "diff", "--cached", "--name-only"), "");

  // It is a project like any other from here on.
  const [entry] = (await listed(t)).projects;
  assert.deepEqual([entry!.id, entry!.state, entry!.git, entry!.configured, entry!.totals!.documents, entry!.inbox], [added.id, "ok", true, true, 0, 0]);
  assert.equal((await get(t, projectApi(added.id, API.project))).status, 200);

  // A folder that is set up already, with specs: project.toml is kept as it is.
  const existing = real(documented({ files: { ".speckeeper/project.toml": 'schema = 1\nid = "game"\n# mine\n', ".gitignore": ".speckeeper/local/\n" } }));
  const seen = await inspect(t, existing);
  assert.deepEqual([seen.ok, seen.configured, seen.specFiles, seen.wouldWrite], [true, true, 1, []]);
  const again = AddProjectResponseSchema.parse((await t.post(API.addProject, { path: existing })).body);
  assert.deepEqual([again.created, again.filesWritten], [false, []]);
  assert.equal(readText(existing, ".speckeeper/project.toml"), 'schema = 1\nid = "game"\n# mine\n');

  // A folder without Git works, and is said to be one.
  const noGit = real(folder({ "src/a.ts": "export const a = 1;\n" }));
  const plain = await inspect(t, noGit);
  assert.deepEqual([plain.ok, plain.git], [true, false]);
  await add(t, noGit);
  assert.equal((await listed(t)).projects.at(-1)!.git, false);

  // A tracked folder that was never set up can be set up later, from its own page.
  const late = real(project(A));
  const { id } = t.registry.add(late);
  assert.equal(PlanResponseSchema.parse((await get(t, projectApi(id, API.plan))).body).configured, false);
  const setUp = AddProjectResponseSchema.parse((await t.post(projectApi(id, API.setUp), {})).body);
  assert.deepEqual([setUp.id, setUp.created, setUp.filesWritten], [id, true, [".speckeeper/project.toml", ".gitignore"]]);
  assert.equal(PlanResponseSchema.parse((await get(t, projectApi(id, API.plan))).body).configured, true);
});

test("adding a project shows what it would connect in Claude Code, and connects it only when the page asks", async () => {
  const part = (state: "missing" | "added") => ({ kind: "server" as const, name: "speckeeper", where: "/home/me/.claude.json", state, detail: null });
  const connected: string[] = [];
  const t = testHost({
    claudeCode: {
      inspect: () => ({ found: true, parts: [part("missing")] }),
      connect: async (root) => {
        connected.push(root);
        return { found: true, parts: [part("added")] };
      },
    },
  });
  const [first, second] = [fixtureRepository(), fixtureRepository()];
  assert.deepEqual((await inspect(t, first)).claudeCode, { found: true, parts: [part("missing")] });
  assert.deepEqual(connected, [], "looking changes nothing");
  assert.equal(AddProjectResponseSchema.parse((await t.post(API.addProject, { path: first })).body).claudeCode, null);
  assert.deepEqual(connected, []);
  assert.deepEqual(AddProjectResponseSchema.parse((await t.post(API.addProject, { path: second, connect: true })).body).claudeCode, { found: true, parts: [part("added")] });
  assert.deepEqual(connected, [second]);
  // A folder that cannot be tracked connects nothing.
  assert.equal((await t.post(API.addProject, { path: second, connect: true })).status, 409);
  assert.deepEqual(connected, [second]);
});

test("the folder dialog is the server's to open, and a cancelled or missing one is said plainly", async () => {
  const repo = fixtureRepository();
  let opened = 0;
  let answer: { result: "chosen" | "cancelled" | "failed"; path: string | null; message: string | null } = { result: "chosen", path: repo, message: null };
  const t = testHost({
    chooseFolder: async () => {
      opened += 1;
      return answer;
    },
  });
  assert.deepEqual(ChooseFolderResponseSchema.parse((await t.post(API.chooseFolder, {})).body), { ok: true, result: "chosen", path: repo, message: null });
  answer = { result: "cancelled", path: null, message: null };
  assert.deepEqual(ChooseFolderResponseSchema.parse((await t.post(API.chooseFolder, {})).body), { ok: true, result: "cancelled", path: null, message: null });
  assert.equal(opened, 2);
  assert.deepEqual(t.registry.list(), [], "choosing a folder tracks nothing by itself");
  // It opens a window on the person's screen: only the page may ask for it.
  assert.equal((await t.app.inject({ method: "GET", url: API.chooseFolder, headers: t.page })).statusCode, 404);
  assert.equal((await t.post(API.chooseFolder, {}, { origin: "http://evil.example" })).status, 403);
  assert.equal(opened, 2);

  // No dialog on this system: the page asks for the path instead.
  const none = testHost({ chooseFolder: null });
  const unsupported = ChooseFolderResponseSchema.parse((await none.post(API.chooseFolder, {})).body);
  assert.deepEqual([unsupported.result, unsupported.path], ["unsupported", null]);
  assert.match(unsupported.message!, /path/);
  assert.equal((await listed(none)).folderDialog, false);

  assert.equal(cleanPath("  ~/code/game/ "), join(homedir(), "code/game/"));
  assert.equal(cleanPath("'/Users/me/My Game'"), "/Users/me/My Game");
  assert.equal(cleanPath("file:///Users/me/My%20Game"), "/Users/me/My Game");
});

test("PRV-05: a hostile folder name or path is data, never markup", async () => {
  const t = testHost();
  const parent = real(folder());
  const name = `<img src=x onerror=alert(1)>"'&<script>alert(2)<\\script>`;
  const dir = join(parent, name);
  mkdirSync(dir);
  put(dir, { "src/a.ts": "export const a = 1;\n" });
  const found = await t.app.inject({ method: "POST", url: API.inspectProject, headers: t.change, payload: JSON.stringify({ path: dir }) });
  assert.deepEqual([InspectProjectResponseSchema.parse(found.json()).name, InspectProjectResponseSchema.parse(found.json()).path], [name, dir]);
  const id = await add(t, dir);
  for (const url of [API.projects, projectApi(id, API.project), projectApi(id, API.plan)]) {
    const res = await t.app.inject({ method: "GET", url, headers: t.page });
    assert.equal(res.statusCode, 200, url);
    // JSON, never a page: the name can only ever be a string in it.
    assert.match(String(res.headers["content-type"]), /^application\/json/);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.match(String(res.headers["content-security-policy"]), /default-src 'none'.*script-src 'self'/);
  }
  const [entry] = (await listed(t)).projects;
  assert.deepEqual([entry!.name, entry!.path], [name, dir]);
  // A path is never taken from a URL: a project is named by its ID alone.
  assert.match(id, /^[a-z0-9]{12}$/);
  assert.equal((await get(t, `/api/p/${encodeURIComponent(dir)}/project`)).status, 404);
  // An error that names the folder is JSON too.
  rmSync(dir, { recursive: true });
  const gone = await t.app.inject({ method: "GET", url: projectApi(id, API.project), headers: t.page });
  assert.equal(gone.statusCode, 404);
  assert.match(String(gone.headers["content-type"]), /^application\/json/);
  assert.ok(message(gone.json()).includes(name));
  // And a path that tries to leave the registry's ways is only a path.
  for (const path of ["/etc/../etc/passwd", `${parent}/../../../../etc`, "/dev/null", "\u0000/tmp"]) {
    const res = await t.post(API.addProject, { path });
    assert.ok(res.status >= 400 && res.status < 500, path);
  }
  assert.deepEqual(t.registry.list().map((p) => p.id), [id]);
});

test("every new mutation is refused from another origin, without the CSRF token and without a session", async () => {
  const { t, dir, id } = await tracked();
  const started = await start(t, id);
  const before = withoutLocal(dir);
  const registry = readFileSync(t.registry.file, "utf8");
  const other = real(folder({ "src/a.ts": "export const a = 1;\n" }));
  const mutations: [string, unknown][] = [
    [API.chooseFolder, {}],
    [API.inspectProject, { path: other }],
    [API.addProject, { path: other }],
    [API.removeProject, { id }],
    [projectApi(id, API.setUp), {}],
    [projectApi(id, API.startRun), { command: "document", paths: ["src/combat"] }],
    [projectApi(id, API.approveRun), { id: started.run.id, approve: true }],
  ];
  for (const [url, body] of mutations) {
    const refused = async (name: string, headers: Record<string, string | undefined>, status: number): Promise<void> => {
      const res = await t.post(url, body, headers);
      assert.equal(res.status, status, `${url}: ${name}`);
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
    assert.equal((await t.app.inject({ method: "GET", url, headers: t.page })).statusCode, 404, `${url} only acts by POST`);
  }
  // Nothing happened: nothing tracked or removed, nothing set up, and the run still waits, with nothing sent.
  assert.equal(readFileSync(t.registry.file, "utf8"), registry);
  assert.equal(existsSync(join(other, ".speckeeper")), false);
  assert.deepEqual(withoutLocal(dir), before);
  const waiting = await runOf(t, id, started.run.id);
  assert.deepEqual([waiting.run.outcome, waiting.run.preview!.approval, waiting.run.usage], ["running", "pending", null]);
  // The reads are a signed-in page's alone as well.
  for (const url of [API.projects, projectApi(id, API.plan)]) {
    assert.equal((await t.app.inject({ method: "GET", url, headers: { host: t.page["host"]! } })).statusCode, 401, url);
    assert.equal((await t.app.inject({ method: "GET", url, headers: { ...t.page, origin: "http://evil.example" } })).statusCode, 403, url);
  }
  assert.equal(CancelRunResponseSchema.parse((await t.post(projectApi(id, API.cancelRun), { id: started.run.id })).body).result, "requested");
  await ended(t, id, started.run.id);
});

// --- Starting document ------------------------------------------------------------

test("NEW-02: the plan for the fixture repository is one proposed document of two files, with no file opened", async () => {
  const { t, dir, id, at } = await tracked();
  const before = tree(dir);
  const { status, body } = await get(t, at(API.plan));
  assert.equal(status, 200, JSON.stringify(body));
  const plan = PlanResponseSchema.parse(body);
  assert.deepEqual(plan.documents, [{ key: "src/combat/**", existing: null, paths: ["src/combat/**"], files: ["src/combat/weapons.test.ts", "src/combat/weapons.ts"], blocked: null, uncommitted: false }]);
  assert.deepEqual(
    { git: plan.git, revision: plan.revision, configured: plan.configured, specRoot: plan.specRoot, model: plan.model, files: plan.files, leftOut: plan.leftOut },
    { git: true, revision: git(dir, "rev-parse", "HEAD").trim(), configured: true, specRoot: "specs", model: "opus", files: 2, leftOut: { excluded: 0, ignored: 0, notSource: 0 } },
  );
  assert.match(plan.notices.join("\n"), /recorded file and no model is asked/);
  // Planning is not a run: nothing is written, not even a lock or a record.
  assert.deepEqual(tree(dir), before);
  assert.deepEqual(RunListResponseSchema.parse((await get(t, at(API.runs))).body).runs, []);
  void id;

  // An existing document is planned as itself, and uncommitted changes to it are said.
  const done = testApp(real(documented()), { env: REPLAY });
  const again = PlanResponseSchema.parse((await done.get(API.plan)).body);
  assert.deepEqual(again.documents.map((d) => [d.key, d.existing?.id, d.files.length, d.uncommitted]), [[SPEC, "combat.weapons", 2, true]]);

  // Nothing to document is a plan with no documents, not an error.
  const empty = testApp(real(repository({ "README.md": "# Nothing here\n", "specs/a.md": A["specs/a.md"] })));
  const nothing = PlanResponseSchema.parse((await empty.get(API.plan)).body);
  assert.deepEqual([nothing.documents.map((d) => d.key), nothing.files], [["*"], 1]);
  const bare = testApp(real(repository({ "specs/a.md": A["specs/a.md"], ".env": "SECRET=1\n" })));
  assert.deepEqual(PlanResponseSchema.parse((await bare.get(API.plan)).body).documents, []);
});

test("UI-08: a started run shows what it would send and sends nothing until approved; approving writes the expected spec", async () => {
  const { t, dir, id, at } = await tracked();
  const head = git(dir, "rev-parse", "HEAD").trim();
  const before = withoutLocal(dir);

  const started = await start(t, id);
  assert.deepEqual([started.run.command, started.run.args, started.run.outcome, started.run.trigger], ["document", ["src/combat"], "running", "manual"]);
  assert.equal(started.preview!.approval, "pending");
  assert.deepEqual(started.preview!.items.map((i) => [i.path, i.kind, i.lines, i.redactions]), [
    ["src/combat/weapons.test.ts", "file", null, 0],
    ["src/combat/weapons.ts", "file", null, 0],
  ]);
  assert.ok(started.preview!.items.every((i) => i.bytes !== null && i.bytes > 0));
  assert.ok(started.preview!.estimatedTokens! > 0);

  // It waits for as long as a person needs. Nothing is sent and nothing is written meanwhile.
  await new Promise((r) => setTimeout(r, 150));
  const waiting = await runOf(t, id, started.run.id);
  assert.deepEqual([waiting.run.outcome, waiting.run.preview!.approval, waiting.run.usage, waiting.run.model], ["running", "pending", null, null]);
  assert.equal(waiting.run.progress!.step, "Waiting for approval to send files");
  assert.deepEqual(waiting.run.documents.map((d) => [d.path, d.state]), [["src/combat/**", "pending"]]);
  assert.deepEqual(withoutLocal(dir), before);
  // The run holds the project's lock while it waits: a second one is refused, with the reason.
  const second = await t.post(at(API.startRun), { command: "document", paths: ["src/combat"] });
  assert.equal(second.status, 409);
  assert.match(message(second.body), /another writing command is running in this project: document/);
  assert.match(message((await t.post(API.removeProject, { id })).body), /a run started here is at work/);

  const approved = ApproveRunResponseSchema.parse((await t.post(at(API.approveRun), { id: started.run.id, approve: true })).body);
  assert.equal(approved.run.preview!.approval, "approved");
  const done = await ended(t, id, started.run.id);
  assert.deepEqual([done.run.outcome, done.run.errors, done.run.notAnalyzed], ["succeeded", [], []]);
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md"), "byte for byte the expected spec");
  assert.deepEqual(Object.keys(JSON.parse(readText(dir, EVIDENCE)).rules), ["AUTOCANNON-01", "HIT-01", "LASER-01"]);
  // Only the spec and its evidence were written; nothing is committed or staged (APP-01).
  const after = withoutLocal(dir);
  assert.deepEqual(Object.keys(after).filter((p) => !(p in before)).sort(), [EVIDENCE, SPEC].sort());
  for (const path of Object.keys(before)) assert.equal(after[path], before[path], path);
  assert.equal(git(dir, "rev-parse", "HEAD").trim(), head);
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");

  // The run is in the activity, with its diff, and what it wrote is in the inbox.
  const runs = RunListResponseSchema.parse((await get(t, at(API.runs))).body).runs;
  assert.deepEqual(runs.map((r) => [r.id, r.command, r.outcome, r.provider]), [[started.run.id, "document", "succeeded", "replay"]]);
  assert.deepEqual([done.run.counts.rulesAdded, done.run.counts.filesWritten, done.inboxItems], [3, 2, 2]);
  assert.ok(done.run.diff.includes("+- [LASER-01] {observed} A laser hit applies its damage on the tick it is fired."));
  // A replayed answer cost nothing that anyone knows: unknown, not zero.
  assert.deepEqual([done.run.usage!.requests, done.run.usage!.costUsd], [0, null]);
  const inbox = InboxResponseSchema.parse((await get(t, at(API.inbox))).body);
  assert.deepEqual([inbox.items[0]!.address, inbox.items[0]!.kind, inbox.items[0]!.runId], [LASER, "worth-confirming", started.run.id]);
  const [entry] = (await listed(t)).projects;
  assert.deepEqual([entry!.totals!.rules.observed, entry!.inbox, entry!.running, entry!.lastRun!.id], [3, 2, null, started.run.id]);

  // An answer is given once, and only to a run that waits here.
  const late = await t.post(at(API.approveRun), { id: started.run.id, approve: true });
  assert.equal(late.status, 409);
  assert.match(message(late.body), /has ended/);
  assert.equal((await t.post(at(API.approveRun), { id: "20260102T030405000Z-000000", approve: true })).status, 404);
  // The lock is free again, and a second run finds nothing new (NEW-05).
  const again = await start(t, id);
  await t.post(at(API.approveRun), { id: again.run.id, approve: true });
  const rerun = await ended(t, id, again.run.id);
  assert.deepEqual([rerun.run.outcome, rerun.run.counts.filesWritten], ["succeeded", 0]);
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md"));
  // The run is over for the server a moment after its record says so.
  let removed = await t.post(API.removeProject, { id });
  for (let i = 0; i < 40 && removed.status === 409; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
    removed = await t.post(API.removeProject, { id });
  }
  assert.equal(RemoveProjectResponseSchema.parse(removed.body).removed, true);
});

test("PRV-02: no request leaves before approval, and declining sends and writes nothing", async () => {
  const fake = new FakeClaude({ output: JSON.parse(readFileSync(RESPONSE, "utf8")) });
  const { t, dir, id, at } = await tracked({ env: fake.env });
  const before = withoutLocal(dir);

  const declined = await start(t, id);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([fake.calls.length, fake.authChecks], [0, 0], "the model's program was not even started");
  const answer = ApproveRunResponseSchema.parse((await t.post(at(API.approveRun), { id: declined.run.id, approve: false })).body);
  assert.equal(answer.run.preview!.approval, "declined");
  const over = await ended(t, id, declined.run.id);
  assert.deepEqual([over.run.outcome, over.run.usage, over.run.preview!.approval], ["declined", null, "declined"]);
  assert.match(over.run.outcomeReason!, /not approved/);
  assert.deepEqual(over.run.documents.map((d) => d.state), ["skipped"]);
  assert.deepEqual(withoutLocal(dir), before, "declining writes nothing");
  assert.equal(fake.calls.length, 0);

  // Approved, the same request goes out once, with the options that were chosen.
  const sent = await start(t, id, { model: "opus", maxRules: 2 });
  assert.deepEqual(sent.run.args, ["src/combat", "--model=opus", "--max-rules=2"]);
  assert.equal(fake.calls.length, 0);
  await t.post(at(API.approveRun), { id: sent.run.id, approve: true });
  const done = await ended(t, id, sent.run.id);
  assert.equal(done.run.outcome, "succeeded", JSON.stringify(done.run.errors));
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0]!.argv[fake.calls[0]!.argv.indexOf("--model") + 1], "opus");
  assert.deepEqual([done.run.usage!.requests, done.run.usage!.costUsd, done.run.counts.rulesAdded], [1, 0.0123, 2]);

  // A dry run asks the model and writes nothing; its diff says what it would write.
  const dry = testHost({ env: fake.env });
  const dryDir = fixtureRepository();
  const dryId = await add(dry, dryDir);
  const tracked2 = withoutLocal(dryDir);
  const dryRun = await start(dry, dryId, { dryRun: true });
  assert.deepEqual(dryRun.run.args, ["src/combat", "--dry-run"]);
  await dry.post(projectApi(dryId, API.approveRun), { id: dryRun.run.id, approve: true });
  const dried = await ended(dry, dryId, dryRun.run.id);
  assert.deepEqual([dried.run.outcome, dried.run.outcomeReason], ["succeeded", "dry run: nothing was written"]);
  assert.deepEqual(withoutLocal(dryDir), tracked2);

  // A request that is not one is refused before any run exists.
  for (const bad of [{ command: "document" }, { command: "document", paths: "src" }, { command: "document", paths: ["src"], model: "--dangerously-skip" }, { command: "document", paths: ["../outside"] }, { command: "nope", paths: [] }, { command: "document", paths: ["src"], maxRules: 0 }]) {
    assert.equal((await t.post(at(API.startRun), bad)).status, 400, JSON.stringify(bad));
  }
  const sync = await t.post(at(API.startRun), { command: "sync", from: "HEAD", baseline: true });
  assert.equal(sync.status, 400);
  assert.match(message(sync.body), /a commit to sync from, or ask for a baseline, not both/);
  assert.equal(RunListResponseSchema.parse((await get(t, at(API.runs))).body).runs.length, 2);
});

test("UI-06: a run started here can be cancelled while it waits and while it works, and is recorded as cancelled", async () => {
  const { t, dir, id, at } = await tracked();
  const before = withoutLocal(dir);
  const waiting = await start(t, id);
  const asked = CancelRunResponseSchema.parse((await t.post(at(API.cancelRun), { id: waiting.run.id })).body);
  assert.equal(asked.result, "requested");
  const stopped = await ended(t, id, waiting.run.id);
  assert.deepEqual([stopped.run.outcome, stopped.run.usage], ["cancelled", null]);
  assert.ok(stopped.run.cancelRequestedAt !== null);
  assert.deepEqual(withoutLocal(dir), before);
  // The answer it waited for can no longer be given.
  assert.equal((await t.post(at(API.approveRun), { id: waiting.run.id, approve: true })).status, 409);
  assert.deepEqual(withoutLocal(dir), before);

  // While the model is being asked: the request is stopped, and nothing is written.
  const hanging = new FakeClaude({ hang: true });
  const busy = await tracked({ env: hanging.env });
  const working = await start(busy.t, busy.id);
  await busy.t.post(busy.at(API.approveRun), { id: working.run.id, approve: true });
  for (let i = 0; i < 200 && hanging.calls.length === 0; i += 1) await new Promise((r) => setTimeout(r, 25));
  assert.equal(hanging.calls.length, 1, "the request is under way");
  assert.equal((await runOf(busy.t, busy.id, working.run.id)).run.outcome, "running");
  await busy.t.post(busy.at(API.cancelRun), { id: working.run.id });
  const cancelled = await ended(busy.t, busy.id, working.run.id);
  assert.equal(cancelled.run.outcome, "cancelled");
  assert.deepEqual(cancelled.run.documents.map((d) => d.state), ["cancelled"]);
  assert.equal(existsSync(join(busy.dir, SPEC)), false);

  // Closing the server ends a run that waits: none is left holding the lock.
  const closing = await tracked();
  const left = await start(closing.t, closing.id);
  await closing.t.app.close();
  const lock = acquireLock({ projectRoot: closing.dir, specRoot: "specs" }, "test");
  lock.release();
  const { getRun } = await import("../../src/runs/index.ts");
  assert.equal((await getRun({ projectRoot: closing.dir, specRoot: "specs" }, left.run.id))!.outcome, "cancelled");
});

test("APP-05: while another command holds the lock a run is not started, and the reason is given", async () => {
  const { t, dir, id, at } = await tracked();
  const lock = acquireLock({ projectRoot: dir, specRoot: "specs" }, "sync");
  try {
    const refused = await t.post(at(API.startRun), { command: "document", paths: ["src/combat"] });
    assert.equal(refused.status, 409);
    assert.match(message(refused.body), new RegExp(`another writing command is running in this project: sync, process ${process.pid}`));
    assert.deepEqual(RunListResponseSchema.parse((await get(t, at(API.runs))).body).runs, [], "no run was recorded");
    // The plan is still there to look at.
    assert.equal((await get(t, at(API.plan))).status, 200);
  } finally {
    lock.release();
  }
  const started = await start(t, id);
  await t.post(at(API.approveRun), { id: started.run.id, approve: false });
  await ended(t, id, started.run.id);
});

test("GIT-08: a model that cannot be asked leaves the run not analyzed, never clean, and says what to do", async () => {
  // No `claude` on the PATH.
  const none = await tracked({ env: { PATH: "/nonexistent", HOME: real(folder()) } });
  const missing = await start(none.t, none.id);
  assert.equal(missing.preview!.approval, "pending", "what would be sent is shown all the same");
  await none.t.post(none.at(API.approveRun), { id: missing.run.id, approve: true });
  const unasked = await ended(none.t, none.id, missing.run.id);
  assert.deepEqual([unasked.run.outcome, unasked.run.counts.filesWritten], ["not-analyzed", 0]);
  assert.deepEqual(unasked.run.documents.map((d) => d.state), ["not-analyzed"]);
  assert.match(unasked.run.notAnalyzed.map((n) => n.reason).join("\n"), /Claude Code is not installed/);
  assert.equal(existsSync(join(none.dir, SPEC)), false);

  // Installed, and not logged in with a subscription.
  const loggedOut = new FakeClaude({ auth: { loggedIn: false, authMethod: "none" } });
  const out = await tracked({ env: loggedOut.env });
  const run = await start(out.t, out.id);
  await out.t.post(out.at(API.approveRun), { id: run.run.id, approve: true });
  const refused = await ended(out.t, out.id, run.run.id);
  assert.equal(refused.run.outcome, "not-analyzed");
  assert.match(refused.run.notAnalyzed.map((n) => n.reason).join("\n"), /not logged in.*claude auth login/);
  assert.equal(loggedOut.calls.length, 0);

  // The provider fails: the service is down, or the machine is offline.
  const down = new FakeClaude({ stdout: "", stderr: "API Error: Connection error. getaddrinfo ENOTFOUND api.anthropic.com", code: 1 });
  const off = await tracked({ env: down.env });
  const failing = await start(off.t, off.id);
  await off.t.post(off.at(API.approveRun), { id: failing.run.id, approve: true });
  const failed = await ended(off.t, off.id, failing.run.id);
  assert.deepEqual([failed.run.outcome, failed.inboxItems], ["not-analyzed", 0]);
  assert.match(failed.run.notAnalyzed.map((n) => n.reason).join("\n"), /Connection error/);
  assert.equal(existsSync(join(off.dir, SPEC)), false);
  assert.equal(InboxResponseSchema.parse((await get(off.t, off.at(API.inbox))).body).items.length, 0);
});

test("APP-04: without Git a run writes only when the person has accepted that it cannot be undone", async () => {
  const t = testHost({ env: REPLAY });
  const dir = real(folder());
  cpSync(join(PROJECT_ROOT, "fixtures/repo"), dir, { recursive: true });
  const id = await add(t, dir);
  const at = (route: string): string => projectApi(id, route);
  const plan = PlanResponseSchema.parse((await get(t, at(API.plan))).body);
  assert.deepEqual([plan.git, plan.revision, plan.documents.map((d) => d.files.length)], [false, "unknown", [2]]);

  const refused = await t.post(at(API.startRun), { command: "document", paths: ["src/combat"] });
  assert.equal(refused.status, 409);
  assert.match(message(refused.body), /not in a Git repository/);
  assert.deepEqual(RunListResponseSchema.parse((await get(t, at(API.runs))).body).runs, []);

  const started = await start(t, id, { acceptNoUndo: true });
  assert.equal(started.run.revision, "unknown");
  await t.post(at(API.approveRun), { id: started.run.id, approve: true });
  const done = await ended(t, id, started.run.id);
  assert.equal(done.run.outcome, "succeeded", JSON.stringify(done.run));
  assert.equal(readText(dir, SPEC), fixtureText("document/expected.md"));
});

test("a spec file with uncommitted changes is skipped unless the person allows it; nothing to document ends the run with the reason", async () => {
  const t = testApp(real(documented({ content: fixtureText("document/expected.md").replace("- [HIT-01] {observed} ", "- [HIT-01] {observed} Edited: ") })), { env: REPLAY });
  const dir = (await listed(t)).projects[0]!.path;
  const spec1 = readText(dir, SPEC);
  const started = startedOf((await t.post(API.startRun, { command: "document", paths: ["src/combat"] })).body);
  await t.post(API.approveRun, { id: started.run.id, approve: true });
  const done = await ended(t, t.id, started.run.id);
  assert.equal(readText(dir, SPEC), spec1);
  assert.equal(done.run.counts.filesWritten, 0);

  // Nothing there to document: the run ends at once, and says why.
  const empty = testApp(real(repository({ "README.md": "# x\n" })), { env: REPLAY });
  const nothing = startedOf((await empty.post(API.startRun, { command: "document", paths: ["src"] })).body);
  assert.deepEqual([nothing.run.outcome, nothing.preview], ["failed", null]);
  assert.match(nothing.run.errors[0]!.message, /there are no tracked files to document under src/);
});

// --- serve ------------------------------------------------------------------------

test("serve inside a project tracks and opens it; outside one it opens the list", async () => {
  const configured = real(folder({ ".speckeeper/project.toml": 'schema = 1\nid = "game"\n', "src/deep/a.ts": "export const a = 1;\n" }));
  assert.equal(projectAt(configured), configured);
  assert.equal(projectAt(join(configured, "src/deep")), configured, "from below, the project is the folder with project.toml");
  const specsOnly = real(project(A));
  assert.equal(projectAt(specsOnly), specsOnly, "a folder with specs/ and no project.toml is shown as before");
  const nowhere = real(folder({ "notes.txt": "x" }));
  assert.equal(projectAt(nowhere), null);

  const dir = registryDir();
  const inside = await startServer({ projectRoot: specsOnly, registryDir: dir, port: 0, webRoot: null });
  onCleanup(inside.close);
  const registry = openRegistry(dir);
  assert.deepEqual(registry.list().map((p) => [p.id, p.path]), [[inside.projectId, specsOnly]]);
  assert.equal(inside.registry, registry.file);
  assert.deepEqual(readdirSync(specsOnly), ["specs"], "tracking the folder serve was started in writes nothing into it");
  const cookie = (server: { port: number; launchUrl: string }): Record<string, string> => ({ cookie: `${sessionCookieName(server.port)}=${secretOf(server)}` });
  const fetchJson = async (server: { port: number; launchUrl: string }, path: string): Promise<{ status: number; body: unknown }> => {
    const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: cookie(server) });
    return { status: res.status, body: await res.json() };
  };
  assert.equal(SessionSchema.parse((await fetchJson(inside, API.session)).body).launchProject, inside.projectId);
  assert.equal((await fetchJson(inside, projectApi(inside.projectId!, API.project))).status, 200);

  // Started again there, it is the same project; started elsewhere, nothing is added and the list is what opens.
  const again = await startServer({ projectRoot: specsOnly, registryDir: dir, port: 0, webRoot: null });
  onCleanup(again.close);
  assert.equal(again.projectId, inside.projectId);
  const outside = await startServer({ projectRoot: null, registryDir: dir, port: 0, webRoot: null });
  onCleanup(outside.close);
  assert.equal(outside.projectId, null);
  assert.equal(SessionSchema.parse((await fetchJson(outside, API.session)).body).launchProject, null);
  assert.deepEqual(ProjectListResponseSchema.parse((await fetchJson(outside, API.projects)).body).projects.map((p) => p.id), [inside.projectId]);
  assert.equal(registry.list().length, 1);

  // With no registry at all: an empty list.
  const fresh = registryDir();
  const empty = await startServer({ registryDir: fresh, port: 0, webRoot: null });
  onCleanup(empty.close);
  assert.deepEqual(ProjectListResponseSchema.parse((await fetchJson(empty, API.projects)).body).projects, []);
  assert.deepEqual(readdirSync(fresh), ["secret"], "only the secret: no list is written until a project is added");
});

test("the serve command reads the registry's place from SPECKEEPER_HOME and says which project it opened", async () => {
  const home = registryDir();
  const serve = (cwd: string): Promise<{ url: string; port: number; project: { id: string; path: string } | null; registry: string }> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "serve", "--no-open", "--json", "--port", "0"], { cwd, env: { ...process.env, [REGISTRY_ENV]: home, SPECKEEPER_DEV_ORIGIN: "http://localhost:5173" } });
      onCleanup(() => void child.kill());
      let out = "";
      let err = "";
      child.stderr.on("data", (c: Buffer) => (err += c.toString()));
      child.stdout.on("data", (c: Buffer) => {
        out += c.toString();
        if (!out.includes("\n")) return;
        child.kill("SIGINT");
        try {
          resolve(JSON.parse(out));
        } catch (e) {
          reject(e);
        }
      });
      child.on("exit", (code) => (out === "" ? reject(new Error(`serve exited with ${code}: ${err}`)) : undefined));
    });
  const dir = real(project(A));
  const inside = await serve(dir);
  assert.deepEqual([inside.project!.path, inside.registry], [dir, join(home, "projects.json")]);
  assert.deepEqual(openRegistry(home).list().map((p) => [p.id, p.path]), [[inside.project!.id, dir]]);
  const outside = await serve(real(folder({ "notes.txt": "x" })));
  assert.equal(outside.project, null);
  assert.equal(openRegistry(home).list().length, 1);
});

// --- Staying signed in ------------------------------------------------------------

test("the secret is the installation's: kept owner-only beside the registry, it admits the same cookie after a restart", async () => {
  const { loadSecret, rotateSecret, findRunning } = await import("../../src/server/index.ts");
  const { statSync } = await import("node:fs");
  const home = join(registryDir(), "made-on-first-use");
  const first = await startServer({ registryDir: home, port: 0, webRoot: null });
  const secret = secretOf(first);
  const file = join(home, "secret");
  assert.equal(readFileSync(file, "utf8"), `${secret}\n`);
  assert.equal(statSync(file).mode & 0o777, 0o600, "the secret is its owner's alone");
  assert.equal(statSync(home).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(home), ["secret"]);

  // A browser gets in with the link once, and keeps a cookie that lasts.
  const login = await fetch(`http://127.0.0.1:${first.port}${API.session}`, { method: "POST", headers: { origin: `http://127.0.0.1:${first.port}`, "content-type": "application/json" }, body: JSON.stringify({ token: secret }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")!;
  assert.match(cookie, /Max-Age=31536000; HttpOnly; SameSite=Strict$/);
  const value = cookie.split(";")[0]!.split("=")[1]!;
  const firstCsrf = SessionSchema.parse(await login.json()).csrfToken;
  await first.close();

  // The server restarts, on another port even: the secret is the same, so the cookie's value is still good.
  const second = await startServer({ registryDir: home, port: 0, webRoot: null });
  onCleanup(second.close);
  assert.equal(secretOf(second), secret);
  const session = (v: string): Promise<Response> => fetch(`http://127.0.0.1:${second.port}${API.session}`, { headers: { cookie: `${sessionCookieName(second.port)}=${v}` } });
  const admitted = await session(value);
  assert.equal(admitted.status, 200);
  // The CSRF token is still new with every launch: an old page reads it again.
  assert.notEqual(SessionSchema.parse(await admitted.json()).csrfToken, firstCsrf);
  assert.equal(await findRunning(second.port, secret), true);
  assert.equal(await findRunning(second.port, "x".repeat(43)), false, "a server with another secret is not this installation's");

  // The rest of the protection is as it was.
  const at = `http://127.0.0.1:${second.port}`;
  assert.equal((await fetch(`${at}${API.projects}`)).status, 401);
  assert.equal((await fetch(`${at}${API.projects}`, { headers: { cookie: `${sessionCookieName(second.port)}=${value}`, origin: "http://evil.example" } })).status, 403);
  const noCsrf = await fetch(`${at}${API.noop}`, { method: "POST", headers: { cookie: `${sessionCookieName(second.port)}=${value}`, origin: at, "content-type": "application/json" }, body: "{}" });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.headers.get("access-control-allow-origin"), null);

  // Rotation locks every browser out at once, also of the server that is running, until it is let in again.
  const rotated = rotateSecret(home);
  assert.notEqual(rotated, secret);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await session(value)).status, 401, "the old cookie is refused");
  assert.equal((await session(rotated)).status, 200);
  assert.equal(await findRunning(second.port, secret), false);
  const relogin = await fetch(`${at}${API.session}`, { method: "POST", headers: { origin: at, "content-type": "application/json" }, body: JSON.stringify({ token: secret }) });
  assert.equal(relogin.status, 401, "the old link no longer lets anyone in");

  // A secret file that others could read is closed; one that is not a secret is replaced.
  chmodSync(file, 0o644);
  assert.equal(loadSecret(home), rotated);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  writeFileSync(file, "short\n");
  const fresh = loadSecret(home);
  assert.match(fresh, /^[\w-]{43}$/);
  assert.equal((await session(rotated)).status, 401);
});

test("serve run while the workspace is already running opens that one, and adds the project it was run in", async () => {
  const home = registryDir();
  const { createServer } = await import("node:net");
  const port = await new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as { port: number };
      probe.close(() => resolve(free));
    });
  });
  const running = await startServer({ registryDir: home, port, webRoot: null });
  onCleanup(running.close);
  const serve = (cwd: string, ...flags: string[]): Promise<{ code: number | null; out: string }> =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "serve", "--no-open", "--json", "--port", String(port), ...flags], { cwd, env: { ...process.env, [REGISTRY_ENV]: home } });
      onCleanup(() => void child.kill());
      let out = "";
      child.stdout.on("data", (c: Buffer) => (out += c.toString()));
      child.on("exit", (code) => resolve({ code, out }));
    });
  const dir = real(project(A));
  const second = await serve(dir);
  assert.equal(second.code, 0, second.out);
  const said = JSON.parse(second.out) as { running: boolean; port: number; url: string; project: { id: string; path: string } };
  assert.deepEqual([said.running, said.port, said.project.path], [true, port, dir]);
  assert.equal(said.url, `http://127.0.0.1:${port}/#token=${secretOf(running)}&project=${said.project.id}`);
  // The server that was running serves the project that was just added.
  const res = await fetch(`http://127.0.0.1:${port}${projectApi(said.project.id, API.project)}`, { headers: { cookie: `${sessionCookieName(port)}=${secretOf(running)}` } });
  assert.equal(res.status, 200);

  // --rotate-secret replaces the secret; the link it gives is the new one and the old cookie is out.
  const old = secretOf(running);
  const rotated = JSON.parse((await serve(real(folder({ "notes.txt": "x" })), "--rotate-secret")).out) as { running: boolean; url: string; project: null };
  assert.deepEqual([rotated.running, rotated.project], [true, null]);
  const now = /#token=([\w-]+)$/.exec(rotated.url)![1]!;
  assert.notEqual(now, old);
  const check = (secret: string): Promise<number> => fetch(`http://127.0.0.1:${port}${API.session}`, { headers: { cookie: `${sessionCookieName(port)}=${secret}` } }).then((r) => r.status);
  assert.deepEqual([await check(old), await check(now)], [401, 200]);
});

// --- Opening a terminal -----------------------------------------------------------

test("UI-13: open terminal opens the selected project's folder, taken from the registry and never from the request", async () => {
  const opened: string[] = [];
  const t = testHost({ openTerminal: async (path) => void opened.push(path) });
  await add(t, fixtureRepository());
  const dir = fixtureRepository();
  const id = await add(t, dir);
  assert.equal((await listed(t)).terminal, true);

  const ok = await t.post(projectApi(id, API.openTerminal), {});
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(opened, [dir]);

  assert.equal((await t.post(projectApi(id, API.openTerminal), { path: "/tmp" })).status, 400);
  assert.equal((await t.post(projectApi("000000000000", API.openTerminal), {})).status, 404);
  assert.equal((await t.post(projectApi(id, API.openTerminal), {}, { [CSRF_HEADER]: undefined })).status, 403);
  assert.deepEqual(opened, [dir], "a refused request opens nothing");
});

test("UI-13: a terminal that cannot be opened is said, and a system without one is reported so the button is left out", async () => {
  const failing = testHost({ openTerminal: () => Promise.reject(new Error("Unable to find application named 'Terminal'")) });
  const failed = await failing.post(projectApi(await add(failing, fixtureRepository()), API.openTerminal), {});
  assert.equal(failed.status, 409);
  assert.match(message(failed.body), /could not be opened: Unable to find application/);

  const none = testHost({ openTerminal: null });
  const id = await add(none, fixtureRepository());
  assert.equal((await listed(none)).terminal, false);
  assert.equal((await none.post(projectApi(id, API.openTerminal), {})).status, 409);
  assert.equal(systemTerminal("linux"), null);
});
