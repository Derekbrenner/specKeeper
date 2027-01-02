/**
 * `speckeeper mcp` across projects, over stdio, and `speckeeper projects`.
 * Every registry is a temporary `SPECKEEPER_HOME`; the real one is never read.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { evidencePath, parseEvidence } from "../src/evidence/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { REGISTRY_ENV } from "../src/server/registry.ts";
import { acquireLock } from "../src/write/index.ts";
import { LASER, PROJECT_TOML, SPEC, disputed, documented, fixtureText } from "./documented.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, folder, put, readText, run, tree } from "./temp.ts";

type Obj = Record<string, any>;
interface Answer {
  readonly isError: boolean;
  readonly data: Obj;
  readonly text: string;
}

const started = new Set<ChildProcessWithoutNullStreams>();
afterEach(() => {
  for (const child of started) child.kill("SIGKILL");
  started.clear();
});

const SETUP = { ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" };
const ADD = { document: "combat.weapons", prefix: "OVERHEAT", text: "A laser overheats after five shots in a row.", examples: ["Given five laser shots, a sixth does not fire."] };
const [A, B, C] = ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"] as const;

const real = (dir: string): string => realpathSync(dir);
/** A project whose specs are committed, by its resolved path. */
function project(): string {
  const dir = documented({ content: fixtureText("document/expected-confirmed.md"), files: SETUP });
  commitAll(dir);
  return real(dir);
}
const entry = (id: string, path: string, name = basename(path)): Obj => ({ id, path, name, addedAt: "2026-01-02T03:04:05.000Z", lastOpenedAt: null });
const registered = (...projects: Obj[]): Record<string, string> => ({ "projects.json": JSON.stringify({ schema: 1, projects }) });
const home = (...projects: Obj[]): string => folder(registered(...projects));

/** A server with its own registry. Every stdout line must be a protocol message, or parsing fails the test. */
async function serve(cwd: string, registry: string, ...args: string[]) {
  const child = spawn(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "mcp", ...args], { cwd, env: { ...process.env, [REGISTRY_ENV]: registry }, stdio: ["pipe", "pipe", "pipe"] });
  started.add(child);
  const lines: string[] = [];
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  const waiting = new Map<number, (message: Obj) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    lines.push(line);
    const message = JSON.parse(line) as Obj;
    waiting.get(message["id"])?.(message);
  });
  let next = 1;
  const request = (method: string, params: Obj): Promise<Obj> => {
    const id = next++;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no answer to ${method} within 20 s; stderr: ${stderr}`)), 20_000);
      waiting.set(id, (m) => (clearTimeout(timer), done(m)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test-agent", version: "1" } });
  return {
    request,
    call: async (name: string, args: Obj = {}): Promise<Answer> => {
      const { result, error } = await request("tools/call", { name, arguments: args });
      assert.equal(error, undefined, JSON.stringify(error));
      return { isError: result.isError, data: result.structuredContent, text: result.content[0].text };
    },
    /** Ends the server and checks that stdout carried one protocol answer per request and nothing else. */
    close: async (): Promise<string> => {
      const ended = new Promise((done) => child.on("close", done));
      child.stdin.end();
      assert.equal(await ended, 0);
      assert.equal(lines.length, next - 1);
      for (const line of lines) assert.equal(JSON.parse(line).jsonrpc, "2.0");
      return stderr;
    },
  };
}

const kind = (a: Answer): string => (assert.equal(a.isError, true, a.text), a.data["error"].kind as string);

test("the default is the project of the working directory, tracked or not, and --project comes before it", async () => {
  const [a, b] = [project(), project()];
  const registry = home(entry(B, b, "Beta"));

  // From a folder inside A, which is not tracked.
  const inside = await serve(join(a, "src/combat"), registry);
  const own = await inside.call("list_requirements", { status: ["any"] });
  assert.deepEqual([own.data["project"], own.data["matched"], own.data["in_project"]], ["game", 3, { id: null, name: basename(a), path: a, default: true }]);
  assert.equal((await inside.call("add_requirement", ADD)).data["in_project"].path, a);
  assert.ok(readText(a, SPEC).includes("[OVERHEAT-01]"));
  assert.match(await inside.close(), new RegExp(`serving ${a} by default`));

  const named = await serve(a, registry, "--project", b);
  assert.deepEqual((await named.call("get_requirement", { address: LASER })).data["in_project"], { id: B, name: "Beta", path: b, default: true });
  // The working directory's own project is then neither the default nor tracked.
  assert.equal(kind(await named.call("list_requirements", { project: a })), "refused");
  await named.close();
});

test("outside any project there is no default: the error lists what is tracked, and naming one works", async () => {
  const b = project();
  const bare = folder({ "src/a.ts": "export const a = 1;\n" });
  const client = await serve(bare, home(entry(B, b, "Beta")));
  for (const [name, args] of [["list_requirements", {}], ["add_requirement", ADD]] as const) {
    const refused = await client.call(name, args);
    assert.equal(kind(refused), "not-a-project");
    assert.match(refused.text, /no default project.*Pass project.*Beta \(id bbbbbbbbbbbb, .*speckeeper init/);
    assert.deepEqual(refused.data["error"].projects, [{ id: B, name: "Beta", path: b }]);
  }
  assert.equal((await client.call("list_projects")).data["default"], null);
  assert.equal((await client.call("list_requirements", { project: "Beta", status: ["any"] })).data["matched"], 3);
  assert.deepEqual(Object.keys(tree(bare)), ["src/a.ts"]);
  assert.match(await client.close(), /with no default/);

  const empty = await serve(bare, folder());
  assert.match((await empty.call("list_requirements")).text, /No project is tracked yet/);
  await empty.close();
});

test("a call reads and writes another tracked project by id, name or path, and the run is recorded there", async () => {
  const [a, b] = [project(), project()];
  const client = await serve(a, home(entry(A, a, "Alpha"), entry(B, b, "Beta")));
  const before = tree(a);
  const link = join(folder(), "link");
  symlinkSync(b, link);
  for (const given of [B, "Beta", b, `${b}/`, link]) {
    assert.deepEqual((await client.call("get_context", { paths: ["src/combat"], project: given })).data["in_project"], { id: B, name: "Beta", path: b, default: false }, given);
  }

  const added = await client.call("add_requirement", { ...ADD, project: B });
  assert.deepEqual([added.isError, added.data["in_project"].name, added.data["in_project"].id], [false, "Beta", B]);
  assert.match(added.data["next"], /project: "bbbbbbbbbbbb"/);
  const address = added.data["address"] as string;
  assert.equal((await client.call("tag_requirements", { targets: [address], set: { feature: ["heat"] }, allow_dirty: true, project: "Beta" })).data["in_project"].id, B);
  put(b, { "src/heat.ts": "export const SHOTS = 5;\n" });
  const code = [{ path: "src/heat.ts", start_line: 1, end_line: 1, quote: "SHOTS = 5" }];
  assert.equal((await client.call("mark_implemented", { address, code, project: b })).data["in_project"].id, B);

  assert.deepEqual((await listRuns(await resolveProject(b))).runs.map((r) => r.command).sort(), ["mcp.add_requirement", "mcp.mark_implemented", "mcp.tag_requirements"]);
  const evidence = parseEvidence(readText(b, evidencePath("combat.weapons")), "combat.weapons");
  assert.ok(evidence.ok);
  const { entered } = evidence.file.rules["OVERHEAT-01"]!;
  assert.deepEqual([entered!.tool, entered!.client], ["mcp.add_requirement", "test-agent 1"]);

  // Nothing is remembered: the next call without project means A again, which was not touched.
  assert.equal((await client.call("get_requirement", { address })).data["error"].kind, "not-found");
  assert.deepEqual(tree(a), before);

  // A failure in B says so, in the text as well.
  appendFileSync(join(b, SPEC), "\n"); // typed by a person, so the file is no longer as the server left it
  const dirty = await client.call("add_requirement", { ...ADD, text: "Another.", project: B });
  assert.equal(kind(dirty), "uncommitted-changes");
  assert.equal(dirty.data["error"].in_project.id, B);
  assert.ok(dirty.text.endsWith(`(in project Beta, ${b})`));
  await client.close();
});

test("ambiguous, unknown and untracked projects are refused with the candidates, and nothing is written", async () => {
  const [a, b, c, untracked] = [project(), project(), project(), project()];
  const client = await serve(a, home(entry(A, a, "Alpha"), entry(B, b, "game"), entry(C, c, "game")));
  const dirs = [a, b, c, untracked];
  const before = dirs.map(tree);

  const ambiguous = await client.call("add_requirement", { ...ADD, project: "game" });
  assert.equal(kind(ambiguous), "invalid-input");
  assert.match(ambiguous.text, /2 projects are called "game".*id or the path/);
  assert.deepEqual(ambiguous.data["error"].projects.map((p: Obj) => p["id"]), [B, C]);

  for (const given of ["nope", "alpha", "../x", "."]) {
    const unknown = await client.call("add_requirement", { ...ADD, project: given });
    assert.equal(kind(unknown), "not-found", given);
    assert.deepEqual(unknown.data["error"].projects.map((p: Obj) => p["id"]), [A, B, C]);
  }
  for (const given of [untracked, join(a, "src"), "/", join(untracked, "gone")]) {
    for (const [name, args] of [["add_requirement", ADD], ["list_requirements", {}]] as const) {
      const refused = await client.call(name, { ...args, project: given });
      assert.equal(kind(refused), "refused", given);
      assert.match(refused.text, /not the folder of a tracked project.*Alpha/);
    }
  }
  assert.equal(kind(await client.call("list_requirements", { project: "" })), "invalid-input");
  assert.equal(kind(await client.call("list_requirements", { project: 7 })), "invalid-input");
  assert.deepEqual(dirs.map(tree), before);
  await client.close();
});

test("list_projects: identity, state, default, totals and pages; it writes nothing", async () => {
  const a = project();
  const b = real(disputed());
  put(b, SETUP);
  const regression = real(disputed("regression"));
  put(regression, SETUP);
  const bare = real(folder({ "specs/x.md": "# Not a spec\n" }));
  const broken = real(folder({ ".speckeeper/project.toml": "schema = 9\n" }));
  const gone = join(real(folder()), "gone");
  // A folder that lost its own project.toml, inside a project that is not tracked.
  const outer = project();
  mkdirSync(join(outer, "nested"));
  const registry = home(entry(B, b, "Beta"), entry(C, regression), entry("dddddddddddd", bare), entry("eeeeeeeeeeee", broken), entry("ffffffffffff", gone, "Gone"), entry("999999999999", join(outer, "nested"), "Nested"));
  const kept = tree(registry);
  // Cited code is gone from A: only a check of the citations can tell.
  put(a, { "src/combat/weapons.ts": "export {};\n" });
  const client = await serve(a, registry);

  const { data } = await client.call("list_projects");
  assert.deepEqual(data["default"], { id: null, name: basename(a), path: a, default: true });
  assert.deepEqual([data["total"], data["returned"], data["next_cursor"], data["citations_checked"], "notes" in data], [7, 7, null, false, false]);
  assert.deepEqual(data["projects"][0], {
    id: null, name: basename(a), path: a, default: true, tracked: false, state: "ok", config_id: "game",
    totals: { documents: 1, rules: 3, by_label: { observed: 2, confirmed: 1 }, by_status: { "test-named": 3 }, open_disputes: 0 },
  });
  assert.deepEqual(data["projects"].map((p: Obj) => [p["state"], p["totals"]?.open_disputes ?? null]), [["ok", 0], ["ok", 1], ["ok", 0], ["not-set-up", 0], ["unreadable", null], ["missing", null], ["not-set-up", null]]);
  assert.match(data["projects"][5].problem, /moved, renamed or deleted/);

  const checked = (await client.call("list_projects", { check_citations: true, limit: 1 })).data;
  assert.deepEqual([checked["projects"][0].totals.by_status, checked["citations_checked"], checked["next_cursor"]], [{ stale: 3 }, true, "1"]);
  const second = (await client.call("list_projects", { limit: 1, cursor: "1" })).data;
  assert.deepEqual([second["projects"][0].id, second["next_cursor"]], [B, "2"]);

  // The gone one, the one without settings and the one whose parent is another project.
  const missing = await client.call("list_requirements", { project: "Gone" });
  assert.equal(kind(missing), "not-found");
  assert.match(missing.text, /moved, renamed or deleted/);
  assert.equal((await client.call("list_requirements", { project: bare })).isError, false);
  assert.equal(kind(await client.call("add_requirement", { ...ADD, project: bare })), "not-a-project");
  assert.equal(kind(await client.call("list_requirements", { project: "Nested" })), "not-a-project");
  assert.equal(kind(await client.call("list_requirements", { project: broken })), "failed");
  assert.deepEqual(Object.keys(tree(bare)), ["specs/x.md"]);
  assert.deepEqual(tree(registry), kept);

  // The registry is read for each call: the person moves the folder back in place, and it is there.
  const back = project();
  renameSync(back, gone);
  assert.equal((await client.call("list_requirements", { project: "Gone" })).isError, false);
  await client.close();
});

test("a damaged registry is reported and left in place; the default project still works", async () => {
  const [a, b] = [project(), project()];
  for (const [content, why] of [["{ damaged", /is damaged/], ['{"schema": 2, "projects": []}', /newer SpecKeeper/]] as const) {
    const registry = folder({ "projects.json": content });
    const client = await serve(a, registry);
    assert.equal((await client.call("list_requirements", { project: a })).isError, false);
    const refused = await client.call("list_requirements", { project: b });
    assert.equal(kind(refused), "refused");
    assert.match(refused.text, why);
    const listed = (await client.call("list_projects")).data;
    assert.equal(listed["total"], 1);
    assert.match(listed["notes"][0], why);
    assert.deepEqual(readdirSync(registry), ["projects.json"], "not set aside by an agent's lookup");
    assert.equal(readText(registry, "projects.json"), content);
    await client.close();
  }
});

test("a lock held in the target project stops a write there and nowhere else", async () => {
  const [a, b] = [project(), project()];
  const client = await serve(a, home(entry(A, a), entry(B, b, "Beta")));
  const lock = acquireLock(await resolveProject(b), "sync");
  try {
    const held = await client.call("add_requirement", { ...ADD, project: B });
    assert.equal(kind(held), "locked");
    assert.deepEqual([held.data["error"].holder_pid, held.data["error"].in_project.id], [process.pid, B]);
    assert.equal((await client.call("add_requirement", ADD)).isError, false);
  } finally {
    lock.release();
  }
  assert.ok(!readText(b, SPEC).includes("OVERHEAT"));
  assert.equal((await client.call("add_requirement", { ...ADD, project: B })).isError, false);
  await client.close();
});

test("every tool but list_projects and add_project takes project, optional and described, and says what the default is", async () => {
  const client = await serve(project(), folder());
  const tools = (await client.request("tools/list", {}))["result"].tools as Obj[];
  for (const tool of tools) {
    assert.match(tool["description"], /the one the session's folder is in/);
    assert.equal(tool["inputSchema"].additionalProperties, false);
    if (tool["name"] === "list_projects" || tool["name"] === "add_project") continue;
    assert.match(tool["inputSchema"].properties.project.description, /id or exact name.*absolute path.*Default:/);
    assert.ok(!(tool["inputSchema"].required ?? []).includes("project"));
    if (!tool["annotations"].readOnlyHint) assert.match(tool["description"], /always pass project explicitly/);
  }
  // A refinement of the original schema still holds with the argument added.
  assert.equal(kind(await client.call("get_context", {})), "invalid-input");
  await client.close();
});

test("speckeeper projects lists the same, as text and JSON", async () => {
  const [a, b] = [project(), project()];
  const saved = process.env[REGISTRY_ENV];
  try {
    process.env[REGISTRY_ENV] = home(entry(B, b, "Beta"));
    const text = await run(a, "projects");
    assert.equal(text.code, 0);
    assert.match(text.out, /\(this folder\)\n {2}not tracked, .*\n {2}3 rules in 1 document: .*\n\nBeta\n {2}id bbbbbbbbbbbb, /);
    const json = JSON.parse((await run(a, "projects", "--json")).out);
    assert.deepEqual([json.ok, json.projects.map((p: Obj) => [p["id"], p["isDefault"], p["totals"].rules])], [true, [[null, true, 3], [B, false, 3]]]);
    process.env[REGISTRY_ENV] = folder({ "projects.json": "{" });
    const damaged = await run(a, "projects");
    assert.equal(damaged.code, 1);
    assert.match(damaged.err, /is damaged/);
    assert.equal((await run(a, "projects", "extra")).code, 2);
  } finally {
    if (saved === undefined) delete process.env[REGISTRY_ENV];
    else process.env[REGISTRY_ENV] = saved;
  }
});
