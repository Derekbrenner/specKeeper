/** UI-20 and MCP-12: projects get on the workspace's list from the command line and from an agent. Every registry is a temporary one. */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { beforeEach, test } from "node:test";
import { main } from "../src/cli/main.ts";
import { createMcpEndpoint } from "../src/mcp/index.ts";
import { noteProject } from "../src/projects/track.ts";
import { REGISTRY_ENV, openRegistry } from "../src/server/registry.ts";
import { folder, put, readText, repository, run, tree } from "./temp.ts";

let home = "";
beforeEach(() => {
  home = folder();
  process.env[REGISTRY_ENV] = home;
});
const listed = (): string[] => openRegistry(home).list().map((p) => p.path);
const source = (): string => realpathSync(repository({ "src/a.ts": "export const a = 1;\n" }));

/** The command line as a person runs it: with the list of projects. */
async function tracking(cwd: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(argv, { cwd, stdout: (t) => (out += t), stderr: (t) => (err += t), track: noteProject });
  return { code, out, err };
}

async function addProject(options: Parameters<typeof createMcpEndpoint>[0], args: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const answer = await createMcpEndpoint(options).receive(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_project", arguments: args, _meta: meta } }));
  const message = (typeof answer === "string" ? JSON.parse(answer) : answer) as Record<string, any>;
  return message["result"];
}

test("UI-20: projects add sets a folder up and lists it, once", async () => {
  const dir = source();
  const first = await run(dir, "projects", "add", "--json");
  assert.equal(first.code, 0, first.err);
  const report = JSON.parse(first.out);
  assert.deepEqual([report.added, report.created, report.project.path, report.project.name], [true, true, dir, basename(dir)]);
  assert.ok(existsSync(join(dir, ".speckeeper/project.toml")));
  const again = JSON.parse((await run(home, "projects", "add", dir, "--json")).out);
  assert.deepEqual([again.added, again.created, again.filesWritten, again.project.id], [false, false, [], report.project.id]);
  assert.deepEqual(listed(), [dir]);
});

test("UI-20: a copy of a project is a project of its own on the list", async () => {
  const dir = source();
  await run(dir, "projects", "add");
  const copy = join(realpathSync(folder()), "copy");
  cpSync(dir, copy, { recursive: true });
  assert.equal((await run(dir, "projects", "add", copy)).code, 0);
  assert.deepEqual(listed(), [dir, copy]);
});

test("UI-20: folders that are no project of their own are refused, and a damaged list is left as it is", async () => {
  const dir = source();
  await run(dir, "projects", "add");
  const before = tree(dir);
  for (const bad of ["src", "missing", homedir()]) assert.equal((await run(dir, "projects", "add", bad)).code, 2, bad);
  assert.equal((await run(dir, "projects", "drop")).code, 2);
  assert.deepEqual([listed(), tree(dir)], [[dir], before]);

  put(home, { "projects.json": "{" });
  const other = source();
  const damaged = await run(other, "projects", "add");
  assert.equal(damaged.code, 1);
  assert.match(damaged.err, /is damaged/);
  assert.equal(readText(home, "projects.json"), "{");
  assert.ok(!existsSync(join(other, ".speckeeper")));
  // A command with work of its own goes on.
  const init = await tracking(other, "init");
  assert.equal(init.code, 0);
  assert.match(init.err, /was not added to the workspace's list.*is damaged/);
});

test("UI-20: init lists the project and a dry run does not", async () => {
  const dir = source();
  assert.equal((await tracking(dir, "init", "--dry-run")).code, 0);
  assert.deepEqual(listed(), []);
  assert.match((await tracking(dir, "init")).out, /Added to the workspace's projects as /);
  assert.deepEqual(listed(), [dir]);
  assert.doesNotMatch((await tracking(dir, "init")).out, /Added to the workspace/);
});

test("UI-20: an import that sends nothing lists nothing", async () => {
  const dir = source();
  for (const flag of ["--offline", "--dry-run"]) await tracking(dir, "document", "src", flag);
  assert.deepEqual(listed(), []);
});

test("MCP-12: an agent adds the session's folder or another one, but not with --only", async () => {
  const [here, there] = [source(), source()];
  const own = await addProject({ cwd: here });
  assert.equal(own["isError"], false, JSON.stringify(own));
  assert.deepEqual([own["structuredContent"].added, own["structuredContent"].set_up, own["structuredContent"].project.path], [true, true, here]);
  assert.equal((await addProject({ cwd: here }, { path: there }))["structuredContent"].added, true);
  assert.deepEqual(listed(), [here, there]);

  mkdirSync(join(here, "sub"));
  const refused = await addProject({ cwd: here }, { path: join(here, "sub") });
  assert.deepEqual([refused["isError"], refused["structuredContent"].error.kind], [true, "refused"]);
  const third = source();
  assert.equal((await addProject({ cwd: third, only: true }))["isError"], true);
  assert.deepEqual([listed(), existsSync(join(third, ".speckeeper"))], [[here, there], false]);
});
