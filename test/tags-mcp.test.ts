/**
 * The tag tools of `speckeeper mcp`, over stdio: a child process and one
 * JSON-RPC message per line. In temporary directories; no model is called.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { realpathSync, appendFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { getRun, listRuns } from "../src/runs/index.ts";
import { AUTOCANNON, HIT, LASER, PROJECT_TOML, SPEC, documented, fixtureText } from "./documented.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, readText, tree } from "./temp.ts";

type Obj = Record<string, any>;

test("over stdio an agent tags requirements, finds the dimensions in use, filters by them and sees what is left per feature", async (t) => {
  const toml = `${PROJECT_TOML}\n[tags.feature]\nvalues = ["combat", "lasers", "mines"]\n`;
  const dir = documented({ content: fixtureText("document/expected-confirmed.md"), files: { ".speckeeper/project.toml": toml, ".gitignore": ".speckeeper/local/\n" } });
  commitAll(dir);
  const child = spawn(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "mcp"], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => void child.kill("SIGKILL"));
  child.stderr.resume();
  const waiting = new Map<number, (message: Obj) => void>();
  // Every line on stdout must be a message: anything else fails to parse here.
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as Obj;
    assert.equal(message["jsonrpc"], "2.0");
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
  const call = async (name: string, args: Obj = {}): Promise<{ isError: boolean; data: Obj; text: string }> => {
    const { result, error } = await request("tools/call", { name, arguments: args });
    assert.equal(error, undefined, JSON.stringify(error));
    return { isError: result.isError, data: result.structuredContent, text: result.content[0].text };
  };
  await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test-agent", version: "1" } });

  const tools = Object.fromEntries(((await request("tools/list", {}))["result"].tools as Obj[]).map((x) => [x["name"], x]));
  assert.deepEqual([tools["summarize_requirements"].annotations.readOnlyHint, tools["tag_requirements"].annotations.readOnlyHint, tools["tag_requirements"].inputSchema.required], [true, false, ["targets"]]);

  // Before any tag: what is declared, with nothing in it.
  const none = (await call("summarize_requirements")).data;
  assert.deepEqual(none, {
    in_project: { id: null, name: basename(dir), path: realpathSync(dir), default: true },
    project: "game",
    dimensions: [{ key: "feature", declared: true, only_listed_values: true, values: ["combat", "lasers", "mines"].map((value) => ({ value, requirements: 0 })), untagged: 3 }],
  });
  assert.deepEqual((await call("list_requirements", { status: ["any"] })).data["requirements"].map((r: Obj) => "tags" in r), [false, false, false]);

  const doc = await call("tag_requirements", { targets: ["combat.weapons"], set: { feature: ["combat"] } });
  assert.deepEqual([doc.isError, doc.data["results"]], [false, [{ target: "combat.weapons", outcome: "tagged", tags: { feature: ["combat"] }, message: null }]]);
  // The file is uncommitted, but as this server left it: the next change needs no word on that.
  // Once a person has typed in it, it does.
  appendFileSync(join(dir, SPEC), "\n");
  const dirty = await call("tag_requirements", { targets: [LASER], set: { feature: ["combat", "lasers"] } });
  assert.equal(dirty.isError, true);
  assert.match(dirty.text, /^uncommitted-changes: .*allow_dirty: true/);
  assert.equal((await call("tag_requirements", { targets: [LASER], set: { feature: ["combat", "lasers"], layer: ["domain"] }, allow_dirty: true })).data["notes"][0], "layer is not a tag declared in project.toml; it declares feature");
  await call("tag_requirements", { targets: [AUTOCANNON], remove: ["feature"], allow_dirty: true });
  const added = await call("add_requirement", { document: "combat.weapons", id: "MINE-01", text: "A mine explodes.", examples: ["It does."], tags: { feature: ["mines"] }, allow_dirty: true });
  assert.deepEqual([added.data["address"], added.data["tags"]], ["combat.weapons#MINE-01", { feature: ["mines"] }]);
  assert.ok(readText(dir, SPEC).includes("tags:\n  feature: combat\nrule_tags:\n  LASER-01: { feature: [combat, lasers], layer: domain }\n  AUTOCANNON-01: { feature: null }\n  MINE-01: { feature: mines }\n---\n"));

  // What is left per feature.
  const summary = (await call("summarize_requirements", { by: "feature" })).data;
  assert.deepEqual([summary["by"], summary["total"], summary["multi_valued"], summary["groups"]], [
    "feature",
    { requirements: 4, by_status: { "test-named": 3, unimplemented: 1 }, by_label: { observed: 2, confirmed: 2 } },
    1,
    [
      { value: "combat", requirements: 2, by_status: { "test-named": 2 }, by_label: { observed: 1, confirmed: 1 } },
      { value: "lasers", requirements: 1, by_status: { "test-named": 1 }, by_label: { confirmed: 1 } },
      { value: "mines", requirements: 1, by_status: { unimplemented: 1 }, by_label: { confirmed: 1 } },
      { value: null, requirements: 1, by_status: { "test-named": 1 }, by_label: { observed: 1 } },
    ],
  ]);
  const left = (await call("summarize_requirements", { by: "feature", status: ["unimplemented"] })).data;
  assert.equal(left["total"].requirements, 1);

  const list = async (args: Obj): Promise<string[]> => (await call("list_requirements", { status: ["any"], ...args })).data["requirements"].map((r: Obj) => r["address"]);
  assert.deepEqual(await list({ tags: { feature: ["combat"] } }), [HIT, LASER]);
  assert.deepEqual(await list({ tags: { feature: ["lasers"], layer: ["domain"] } }), [LASER]);
  assert.deepEqual(await list({ untagged: ["feature"] }), [AUTOCANNON]);
  assert.deepEqual((await call("list_requirements")).data["requirements"][0].tags, { feature: ["mines"] });
  assert.deepEqual((await call("get_requirement", { address: LASER })).data["requirement"].tags, { feature: ["combat", "lasers"], layer: ["domain"] });
  assert.deepEqual((await call("get_context", { paths: ["src/combat"] })).data["documents"][0].rules[0].tags, { feature: ["combat"] });

  // Mistakes are answered, change nothing and leave the project's own list of values intact.
  const before = tree(dir);
  for (const [args, why] of [
    [{ targets: [LASER], set: { feature: ["laser"] }, allow_dirty: true }, /^refused: "laser" is not a value of feature in project\.toml; it lists combat, lasers, mines/],
    [{ targets: ["combat.weapons#NONE-01"], set: { feature: ["combat"] } }, /^refused: nothing was tagged: no rule \[NONE-01\]/],
    [{ targets: ["../etc"], set: { feature: ["combat"] } }, /targets/],
    [{ targets: [LASER], set: { "a: b": ["x"] } }, /^invalid-input/],
    [{ targets: [LASER], set: { layer: ["x\n---\nid: evil"] }, allow_dirty: true }, /single line/],
    [{ targets: [LASER] }, /say what to change/],
    [{ targets: [LASER], remove: ["feature"], force: true }, /^invalid-input/],
  ] as [Obj, RegExp][]) {
    const refused = await call("tag_requirements", args);
    assert.equal(refused.isError, true, JSON.stringify(args));
    assert.match(refused.text, why);
  }
  assert.deepEqual(tree(dir), before);

  // Every change is a run named after its tool.
  child.stdin.end();
  const found = await resolveProject(dir);
  const runs = (await listRuns(found)).runs;
  // The refused write to an uncommitted file is on record as well.
  assert.deepEqual(runs.map((r) => r.command).sort(), ["mcp.add_requirement", ...Array(4).fill("mcp.tag_requirements")]);
  const add = (await getRun(found, runs.find((r) => r.command === "mcp.add_requirement")!.id))!;
  assert.ok(add.args.join(" ").includes("--tag feature=mines"));
});
