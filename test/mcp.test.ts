/**
 * `speckeeper mcp`, driven as a client drives it: a child process, JSON-RPC
 * messages one per line on its stdin, answers read from its stdout. In
 * temporary directories; no model is ever called.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, existsSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, test } from "node:test";
import { resolveProject } from "../src/cli/project.ts";
import { evidencePath, parseEvidence } from "../src/evidence/index.ts";
import { MAX_MESSAGE_BYTES, SERVER_NAME, SUPPORTED_VERSIONS, TOOLS, createMcpEndpoint } from "../src/mcp/index.ts";
import { loadRequirement } from "../src/requirements/index.ts";
import { listRuns } from "../src/runs/index.ts";
import { acquireLock } from "../src/write/index.ts";
import { AUTOCANNON, HIT, LASER, PROJECT_TOML, SPEC, disputed, documented, fixtureText } from "./documented.ts";
import { PROJECT_ROOT } from "./helpers.ts";
import { commitAll, folder, put, readText, tree } from "./temp.ts";

type Obj = Record<string, any>;

/** Servers a test started. Whatever a failed test left running is stopped, so that the test run ends. */
const started = new Set<ChildProcessWithoutNullStreams>();
afterEach(() => {
  for (const child of started) child.kill("SIGKILL");
  started.clear();
});

/** A stdio client: every line the server writes to stdout is kept, and must be a JSON-RPC message. */
class Client {
  readonly lines: string[] = [];
  stderr = "";
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #waiting = new Map<number | string, (message: Obj) => void>();
  #next = 1;
  readonly exited: Promise<number | null>;

  constructor(dir: string, ...args: string[]) {
    this.#child = spawn(process.execPath, [join(PROJECT_ROOT, "src/cli/main.ts"), "mcp", ...args], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
    started.add(this.#child);
    this.#child.stderr.on("data", (chunk) => (this.stderr += String(chunk)));
    this.exited = new Promise((done) => this.#child.on("close", (code) => done(code)));
    createInterface({ input: this.#child.stdout }).on("line", (line) => {
      this.lines.push(line);
      const message = JSON.parse(line) as Obj;
      this.#waiting.get(message.id)?.(message);
    });
  }

  send(raw: string): void {
    this.#child.stdin.write(`${raw}\n`);
  }

  notify(method: string, params: Obj = {}): void {
    this.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  /** The whole response, result or error. */
  request(method: string, params?: Obj): Promise<Obj> {
    const id = this.#next++;
    const answer = this.answerTo(id);
    this.send(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }));
    return answer;
  }

  /** The next response with this id: for raw lines. An answer that does not come fails the test instead of hanging it. */
  answerTo(id: number | string | null): Promise<Obj> {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no answer to ${id} within 20 s; stderr: ${this.stderr}`)), 20_000);
      this.#waiting.set(id as never, (message) => {
        clearTimeout(timer);
        done(message);
      });
    });
  }

  /** A tool's structured result; `isError` says whether it refused. */
  async call(name: string, args: Obj = {}): Promise<{ isError: boolean; data: Obj; text: string }> {
    const { result, error } = await this.request("tools/call", { name, arguments: args });
    assert.equal(error, undefined, JSON.stringify(error));
    assert.equal(result.content[0].type, "text");
    return { isError: result.isError === true, data: result.structuredContent, text: result.content[0].text };
  }

  /** Closes stdin, which is how a client stops a stdio server. */
  async close(): Promise<number | null> {
    this.#child.stdin.end();
    return this.exited;
  }
}

const SETUP = { ".speckeeper/project.toml": PROJECT_TOML, ".gitignore": ".speckeeper/local/\n" };
/** The fixture with LASER-01 confirmed, committed. */
function project(): string {
  const dir = documented({ content: fixtureText("document/expected-confirmed.md"), files: SETUP });
  commitAll(dir);
  return dir;
}
async function connect(dir: string, ...args: string[]): Promise<Client> {
  const client = new Client(dir, ...args);
  const { result } = await client.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test-agent", version: "1.2.3" } });
  assert.equal(result.protocolVersion, "2025-11-25");
  client.notify("notifications/initialized");
  return client;
}
const HEAT = "export const OVERHEAT_SHOTS = 5;\n\nexport function overheated(shots: number): boolean {\n  return shots >= OVERHEAT_SHOTS;\n}\n";
const HEAT_TEST = 'test("a sixth shot in a row does not fire", () => {\n  assert.equal(overheated(5), true);\n});\n';
const OVERHEAT = "combat.weapons#OVERHEAT-01";
const ADD = { document: "combat.weapons", prefix: "OVERHEAT", text: "A laser overheats after five shots in a row.", examples: ["Given five laser shots on ticks 1 to 5, a sixth on tick 6 does not fire."] };

test("an agent's whole flow over stdio: list, add, mark with a wrong quote, mark, name a test, see it verified", async () => {
  const dir = project();
  const client = await connect(dir);

  // The handshake of a client from before 2026-07-28, and what the server says about itself.
  const init = JSON.parse(client.lines[0]!).result;
  assert.deepEqual([init.capabilities, init.serverInfo.name, typeof init.serverInfo.version], [{ tools: {}, prompts: {} }, SERVER_NAME, "string"]);
  assert.match(init.instructions, /add_requirement only for a requirement the user asked for/);
  assert.deepEqual((await client.request("ping")).result, {});

  // The tools: named, described, with strict JSON Schema input, and what they never do said in words.
  const listed = (await client.request("tools/list")).result.tools as Obj[];
  assert.deepEqual(listed.map((t) => t.name), ["document_project", "list_requirements", "summarize_requirements", "get_requirement", "get_context", "list_plans", "add_requirement", "tag_requirements", "mark_implemented", "list_documents", "get_document", "write_document", "add_requirements", "move_requirements", "remove_document", "list_decisions", "record_decisions", "adopt_edits", "check_spec", "get_workflow", "list_projects"]);
  for (const tool of listed) {
    assert.deepEqual([tool.inputSchema.type, tool.inputSchema.additionalProperties], ["object", false], tool.name);
    assert.ok(tool.description.length > 100 && typeof tool.title === "string");
    for (const [name, property] of Object.entries(tool.inputSchema.properties as Obj)) assert.ok(typeof property.description === "string" && property.description.length > 10, `${tool.name}.${name} is described`);
  }
  const byName = Object.fromEntries(listed.map((t) => [t.name, t]));
  assert.deepEqual(["list_requirements", "get_requirement", "get_context"].map((n) => byName[n].annotations.readOnlyHint), [true, true, true]);
  assert.deepEqual([byName.add_requirement.annotations.readOnlyHint, byName.add_requirement.annotations.destructiveHint, byName.mark_implemented.annotations.destructiveHint], [false, false, false]);
  assert.deepEqual(byName.add_requirement.inputSchema.required, ["document", "text", "examples"]);
  assert.match(byName.add_requirement.description, /Do not use it to .* confirm an observed rule or to settle a dispute/);
  assert.match(byName.mark_implemented.description, /never that it passes: no test is run/);
  assert.match(byName.list_requirements.description, /SpecKeeper never runs them/);
  assert.ok(!listed.some((t) => /delete|resolve|confirm_|reject/.test(t.name)), "nothing deletes a rule, resolves or confirms");
  assert.match(byName.remove_document.description, /Refused while the document has a rule in force/);

  // One call with no arguments: what is left to build. Here, nothing yet.
  const before = tree(dir);
  const empty = await client.call("list_requirements");
  assert.deepEqual([empty.isError, empty.data.matched, empty.data.requirements, empty.data.counts.total, empty.data.counts.by_status], [false, 0, [], 3, { verified: 3 }]);
  const every = await client.call("list_requirements", { status: ["any"], limit: 2 });
  assert.deepEqual([every.data.requirements.map((r: Obj) => r.address), every.data.next_cursor], [[HIT, LASER], "2"]);
  const rest = await client.call("list_requirements", { status: ["any"], limit: 2, cursor: "2" });
  assert.deepEqual([rest.data.requirements.map((r: Obj) => [r.address, r.label, r.status]), rest.data.next_cursor], [[[AUTOCANNON, "observed", "verified"]], null]);
  assert.deepEqual((await client.call("list_requirements", { status: ["any"], label: ["confirmed"], paths: ["src/combat"], query: "laser" })).data.requirements.map((r: Obj) => r.address), [LASER]);

  // Context for the code about to change: labels, standing and status.
  const context = await client.call("get_context", { paths: ["src/combat/weapons.ts"] });
  assert.deepEqual(context.data.documents[0].rules.map((r: Obj) => [r.address, r.label, r.standing, r.status]), [
    [HIT, "observed", "behavior", "verified"],
    [LASER, "confirmed", "intent", "verified"],
    [AUTOCANNON, "observed", "behavior", "verified"],
  ]);
  assert.deepEqual((await client.call("get_context", { query: "autocannon" })).data.documents[0].rules.map((r: Obj) => r.address), [AUTOCANNON]);
  assert.equal((await client.call("get_context", {})).isError, true);
  assert.deepEqual(tree(dir), before, "reading writes nothing, not even local state");

  // Add: confirmed at once, unimplemented, of agent origin, with the client's name in the audit trail.
  const added = await client.call("add_requirement", { ...ADD, note: "the user asked for overheating" });
  assert.deepEqual([added.isError, added.data.address, added.data.label, added.data.status, added.data.origin, added.data.document_created], [false, OVERHEAT, "confirmed", "unimplemented", "agent", false]);
  assert.ok(readText(dir, SPEC).includes("- [OVERHEAT-01] A laser overheats after five shots in a row.\n"));
  const todo = await client.call("list_requirements");
  assert.deepEqual(todo.data.requirements, [{ address: OVERHEAT, label: "confirmed", status: "unimplemented", origin: "agent", text: ADD.text, examples: ADD.examples, change: "new" }]);
  assert.deepEqual((await client.call("list_requirements", { status: ["any"], origin: ["agent"] })).data.requirements.map((r: Obj) => r.address), [OVERHEAT]);
  const one = (await client.call("get_requirement", { address: OVERHEAT })).data.requirement;
  assert.deepEqual([one.entered.via, one.entered.tool, one.entered.client, one.entered.note, one.codeState], ["agent", "mcp.add_requirement", "test-agent 1.2.3", "the user asked for overheating", null]);
  // Once a person has typed in the uncommitted spec file, a second addition is refused until told that is fine.
  appendFileSync(join(dir, SPEC), "\n");
  const second = { document: "combat.weapons", prefix: "OVERHEAT", text: "Heat falls by one each tick without a shot.", examples: ["Given 3 heat and no shot on tick 4, heat is 2."] };
  const dirty = await client.call("add_requirement", second);
  assert.deepEqual([dirty.isError, dirty.data.error.kind], [true, "uncommitted-changes"]);
  assert.match(dirty.text, /uncommitted changes.*allow_dirty: true/);
  assert.equal((await client.call("add_requirement", { ...second, allow_dirty: true })).data.address, "combat.weapons#OVERHEAT-02");

  // The agent writes the code and a test, and cites it. A wrong quote is refused with the reason, and nothing is recorded.
  put(dir, { "src/combat/heat.ts": HEAT, "src/combat/heat.test.ts": HEAT_TEST });
  const wrong = await client.call("mark_implemented", { address: OVERHEAT, code: [{ path: "src/combat/heat.ts", start_line: 3, end_line: 5, quote: "return shots > OVERHEAT_SHOTS;" }] });
  assert.deepEqual([wrong.isError, wrong.data.ok, wrong.data.error.kind, wrong.data.error.problems.map((p: Obj) => [p.reference, p.kind])], [true, false, "invalid-input", [["src/combat/heat.ts:3-5", "quote"]]]);
  assert.match(wrong.text, /the quote is not in src\/combat\/heat\.ts/);
  assert.equal((await client.call("get_requirement", { address: OVERHEAT })).data.requirement.status, "unimplemented");

  const marked = await client.call("mark_implemented", { address: OVERHEAT, code: [{ path: "src/combat/heat.ts", start_line: 3, end_line: 5, quote: "return shots >= OVERHEAT_SHOTS;" }] });
  assert.deepEqual([marked.isError, marked.data.status, marked.data.code, marked.data.code_state], [false, "implemented", ["src/combat/heat.ts:3-5"], "in the working tree, not committed"]);
  const verified = await client.call("mark_implemented", { address: OVERHEAT, tests: [{ path: "src/combat/heat.test.ts", name: "a sixth shot in a row does not fire" }] });
  assert.deepEqual([verified.data.status, verified.data.tests], ["verified", ['src/combat/heat.test.ts "a sixth shot in a row does not fire"']]);
  assert.match(verified.data.status_means, /whether the test passes is not known/);
  assert.deepEqual((await client.call("list_requirements")).data.requirements.map((r: Obj) => r.address), ["combat.weapons#OVERHEAT-02"]);

  // Committed, and marked again: the commit is recorded.
  const head = commitAll(dir);
  const committed = await client.call("mark_implemented", { address: OVERHEAT, code: [{ path: "src/combat/heat.ts", start_line: 4, end_line: 4, quote: "return shots >= OVERHEAT_SHOTS;" }] });
  assert.equal(committed.data.code_state, `committed at ${head}`);
  const detail = (await client.call("get_requirement", { address: OVERHEAT })).data.requirement;
  assert.deepEqual([detail.status, detail.codeState, detail.implemented.commit, detail.implemented.by, detail.implemented.client], ["verified", "committed", head, "agent", "test-agent 1.2.3"]);

  // The code changes under the citation: the listing says stale, without anything being rewritten.
  writeFileSync(join(dir, "src/combat/heat.ts"), HEAT.replace(">=", ">"));
  const stale = (await client.call("list_requirements", { status: ["stale"] })).data.requirements;
  assert.deepEqual(stale.map((r: Obj) => [r.address, r.code, r.notes]), [[OVERHEAT, ["src/combat/heat.ts:4-4 (gone)"], ["src/combat/heat.ts:4-4 no longer holds the cited quote"]]]);

  // Every mutation is a run named after the tool; refusals of input are not runs.
  const found = await resolveProject(dir);
  assert.deepEqual((await listRuns(found)).runs.map((r) => [r.command, r.outcome]).reverse(), [
    ["mcp.add_requirement", "succeeded"],
    ["mcp.add_requirement", "succeeded"], // The one that skipped the uncommitted file: a run that wrote nothing.
    ["mcp.add_requirement", "succeeded"],
    ["mcp.mark_implemented", "succeeded"],
    ["mcp.mark_implemented", "succeeded"],
    ["mcp.mark_implemented", "succeeded"],
  ]);
  assert.equal((await loadRequirement(found, OVERHEAT))!.origin, "agent");

  // stdout carried protocol messages and nothing else; stdin closing ends the server.
  assert.equal(await client.close(), 0);
  for (const line of client.lines) {
    const message = JSON.parse(line);
    assert.ok(message.jsonrpc === "2.0" && "id" in message && ("result" in message) !== ("error" in message), line.slice(0, 200));
  }
  assert.match(client.stderr, /speckeeper mcp: serving .* over stdio/);
  assert.match(client.stderr, /mark_implemented: invalid-input/, "refusals are logged to stderr");
});

test("the 2026-07-28 protocol: no handshake, the version and capabilities in each request, discovery, and its error codes", async () => {
  const dir = project();
  const client = new Client(folder(), "--project", dir);
  const meta = (extra: Obj = {}): Obj => ({ _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "modern-agent", version: "9" }, ...extra } });

  const discover = (await client.request("server/discover", meta())).result;
  assert.deepEqual([discover.resultType, discover.supportedVersions, discover.capabilities, discover._meta["io.modelcontextprotocol/serverInfo"].name], ["complete", [...SUPPORTED_VERSIONS], { tools: {}, prompts: {} }, SERVER_NAME]);
  assert.equal(discover.supportedVersions[0], "2026-07-28");

  const list = (await client.request("tools/list", meta())).result;
  assert.deepEqual([list.resultType, list.tools.length, list.ttlMs >= 0, list.cacheScope], ["complete", TOOLS.length, true, "public"]);
  const called = (await client.request("tools/call", { ...meta(), name: "add_requirement", arguments: ADD })).result;
  assert.deepEqual([called.resultType, called.isError, called.structuredContent.address, JSON.parse(called.content[0].text).address], ["complete", false, OVERHEAT, OVERHEAT]);
  assert.equal(called._meta["io.modelcontextprotocol/serverInfo"].name, SERVER_NAME);
  // Stateless: who called is read from that request.
  const parsed = parseEvidence(readText(dir, evidencePath("combat.weapons")), "combat.weapons");
  assert.ok(parsed.ok);
  assert.equal(parsed.file.rules["OVERHEAT-01"]!.entered!.client, "modern-agent 9");

  const error = async (method: string, params?: Obj): Promise<Obj> => (await client.request(method, params)).error;
  const unsupported = await error("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01", "io.modelcontextprotocol/clientCapabilities": {} } });
  assert.deepEqual([unsupported.code, unsupported.message, unsupported.data.requested, unsupported.data.supported.includes("2026-07-28")], [-32022, "Unsupported protocol version", "2099-01-01", true]);
  assert.equal((await error("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } })).code, -32602, "capabilities are required with the version");
  assert.deepEqual([(await error("tools/call", { ...meta(), name: "delete_requirement", arguments: {} })).code, (await error("resources/list", meta())).code], [-32602, -32601]);
  assert.equal((await error("tools/call", { ...meta(), name: 7 })).code, -32602);

  // Lines that are not requests.
  const next = client.answerTo(null);
  client.send("this is not json");
  assert.equal((await next).error.code, -32700);
  const batch = client.answerTo(null);
  client.send(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]));
  assert.equal((await batch).error.code, -32600);
  const huge = client.answerTo(null);
  client.send(JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "add_requirement", arguments: { ...ADD, text: "x".repeat(MAX_MESSAGE_BYTES) } } }));
  assert.match((await huge).error.message, /at most 1048576 bytes/);
  // Notifications and stray responses get no answer; the server keeps serving.
  const count = client.lines.length;
  client.notify("notifications/cancelled", { requestId: 1 });
  client.send(JSON.stringify({ jsonrpc: "2.0", id: 5, result: {} }));
  client.send("");
  assert.deepEqual((await client.request("ping", meta())).result.resultType, "complete");
  assert.equal(client.lines.length, count + 1);
  assert.equal(await client.close(), 0);
  for (const line of client.lines) assert.equal(JSON.parse(line).jsonrpc, "2.0");
});

test("hostile and mistaken input comes back as a tool error and changes nothing", async () => {
  const outside = folder({ "secret.ts": "export const KEY = 1;\n" });
  const dir = project();
  symlinkSync(join(outside, "secret.ts"), join(dir, "src/link.ts"));
  const client = await connect(dir);
  await client.call("add_requirement", ADD);
  const kept = (): Record<string, string> => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => !path.startsWith(".speckeeper/local/")));
  const before = kept();
  const refused = async (name: string, args: Obj, kind: string, why: RegExp): Promise<void> => {
    const result = await client.call(name, args);
    assert.deepEqual([result.isError, result.data.ok, result.data.error.kind], [true, false, kind], `${name} ${JSON.stringify(args).slice(0, 200)}: ${result.text}`);
    assert.match(result.text, why);
  };
  const add = (change: Obj): Obj => ({ ...ADD, text: "Another rule entirely.", allow_dirty: true, ...change });
  const cite = (path: string, quote = "export const KEY = 1;"): Obj => ({ address: OVERHEAT, code: [{ path, start_line: 1, end_line: 1, quote }] });

  // Text that would smuggle a label, a second line, or a book.
  await refused("add_requirement", add({ text: "{observed} A rule that claims a label." }), "refused", /text: must not start with braces/);
  await refused("add_requirement", add({ text: "{confirmed}{disputed} x" }), "refused", /must not start with braces/);
  await refused("add_requirement", add({ text: "One.\n- [LASER-01] {retired} Two." }), "refused", /text: must be a single line/);
  await refused("add_requirement", add({ examples: ["Fine.", "Bad\n## Requirements"] }), "refused", /examples\.1: must be a single line/);
  await refused("add_requirement", add({ text: "x".repeat(2001) }), "invalid-input", /text: /);
  await refused("add_requirement", add({ examples: [] }), "invalid-input", /examples: /);
  await refused("add_requirement", add({ examples: Array.from({ length: 21 }, (_, i) => `Example ${i}.`) }), "invalid-input", /examples: /);
  // A document ID is not a path; a title cannot break out of the front matter.
  await refused("add_requirement", add({ document: "../../etc/passwd" }), "refused", /document: must be a document ID/);
  await refused("add_requirement", add({ document: "/tmp/x" }), "refused", /document: must be a document ID/);
  await refused("add_requirement", add({ document: "new.doc", title: "T\n---\nid: other" }), "refused", /title: /);
  await refused("add_requirement", add({ document: "new.doc", paths: ["../../**"] }), "refused", /paths/);
  await refused("add_requirement", add({ id: "LASER-01", prefix: undefined }), "refused", /LASER-01/);
  // Unknown and mistyped arguments are refused, not ignored.
  await refused("add_requirement", add({ label: "observed" }), "invalid-input", /Unrecognized key/);
  await refused("add_requirement", add({ confirm: true }), "invalid-input", /Unrecognized key/);
  await refused("add_requirement", { document: "combat.weapons" }, "invalid-input", /text: /);
  await refused("list_requirements", { limit: 100000 }, "invalid-input", /limit: /);
  await refused("list_requirements", { cursor: "1; rm -rf /" }, "invalid-input", /cursor: /);
  await refused("list_requirements", { paths: ["../.."] }, "invalid-input", /the path "\.\.\/\.\." /);
  await refused("get_context", { paths: ["/etc"] }, "invalid-input", /the path "\/etc" /);
  await refused("get_requirement", { address: "nope#X-01" }, "not-found", /no rule in force has the address/);

  // Citations cannot reach outside the project, through a link, or into SpecKeeper's own files.
  await refused("mark_implemented", cite("../secret.ts"), "refused", /code\.0\.path: must not contain \.\./);
  await refused("mark_implemented", cite(join(outside, "secret.ts")), "refused", /code\.0\.path: must be relative to the project root/);
  await refused("mark_implemented", cite("src/link.ts"), "invalid-input", /src\/link\.ts does not exist in the project, or is not a regular file/);
  await refused("mark_implemented", cite(".speckeeper/project.toml", 'id = "game"'), "invalid-input", /SpecKeeper's own state/);
  await refused("mark_implemented", cite("src/combat/weapons.ts", "x".repeat(4001)), "invalid-input", /quote: /);
  await refused("mark_implemented", { address: OVERHEAT, code: [{ path: "src/combat/weapons.ts", start_line: 0, end_line: 1, quote: "x" }] }, "invalid-input", /start_line: /);
  await refused("mark_implemented", { address: OVERHEAT }, "refused", /cite code, name a test, or both/);
  // Observed rules are a person's to confirm; nothing here does it.
  await refused("mark_implemented", { address: AUTOCANNON, code: [{ path: "src/combat/weapons.ts", start_line: 19, end_line: 22, quote: "world.pending.push" }] }, "refused", /the rule is observed/);
  assert.deepEqual(kept(), before, "none of it wrote a byte of spec or evidence");
  assert.equal(existsSync(join(outside, "specs")), false);
  await client.close();

  // A disputed rule stays disputed: the agent is told who settles it.
  const contested = disputed();
  put(contested, SETUP);
  const other = await connect(contested);
  const result = await other.call("mark_implemented", { address: LASER, code: [{ path: "src/combat/weapons.ts", start_line: 14, end_line: 17, quote: "target.health -= LASER_DAMAGE;" }] });
  assert.deepEqual([result.isError, result.data.error.kind], [true, "refused"]);
  assert.match(result.text, /the rule is disputed/);
  assert.ok(readText(contested, SPEC).includes("- [LASER-01] {disputed} "));
  await other.close();
});

test("a held lock, a folder that is not a project and a folder without Git are answered, not crashed on", async () => {
  const dir = project();
  const client = await connect(dir);
  const found = await resolveProject(dir);
  const lock = acquireLock(found, "sync");
  try {
    const held = await client.call("add_requirement", ADD);
    assert.deepEqual([held.isError, held.data.error.kind, held.data.error.holder_pid], [true, "locked", process.pid]);
    assert.match(held.text, /another writing command is running in this project: sync, process \d+.*Nothing was written\. Wait for it to finish and call again\./);
    const marking = await client.call("mark_implemented", { address: LASER, code: [{ path: "src/combat/weapons.ts", start_line: 14, end_line: 17, quote: "target.health -= LASER_DAMAGE;" }] });
    assert.equal(marking.data.error.kind, "locked");
    // Reading needs no lock.
    assert.equal((await client.call("list_requirements", { status: ["any"] })).data.matched, 3);
  } finally {
    lock.release();
  }
  assert.ok(!readText(dir, SPEC).includes("OVERHEAT"));
  assert.equal((await client.call("add_requirement", ADD)).data.address, OVERHEAT);
  await client.close();

  // Not a project: reading says there is nothing; writing is refused, and the server sets nothing up.
  const bare = folder({ "src/a.ts": "export const a = 1;\n" });
  const nowhere = await connect(bare, "--project", bare); // Without --project such a folder is no default: test/mcp-projects.test.ts.
  assert.equal((await nowhere.call("list_requirements")).data.counts.total, 0);
  const refused = await nowhere.call("add_requirement", ADD);
  assert.deepEqual([refused.isError, refused.data.error.kind], [true, "not-a-project"]);
  assert.match(refused.text, /speckeeper init/);
  assert.deepEqual(Object.keys(tree(bare)), ["src/a.ts"]);
  await nowhere.close();

  // A project without Git: the tool call is the confirmation, and status works from the working tree.
  const plain = folder({ ".speckeeper/project.toml": PROJECT_TOML, "src/a.ts": "export const a = 1;\n" });
  const ungit = await connect(plain);
  assert.equal((await ungit.call("add_requirement", { ...ADD, document: "core.a" })).data.address, "core.a#OVERHEAT-01");
  const marked = await ungit.call("mark_implemented", { address: "core.a#OVERHEAT-01", code: [{ path: "src/a.ts", start_line: 1, end_line: 1, quote: "export const a = 1;" }] });
  assert.deepEqual([marked.data.status, marked.data.code_state], ["implemented", "in the working tree, not committed"]);
  await ungit.close();

  assert.equal((await new Client(dir, "--project", "no/such/folder").exited), 2, "a folder that does not exist is a usage error");
});

test("the endpoint without a transport: one line in, one line out, and a tool that throws is a tool error", async () => {
  const dir = project();
  const logged: string[] = [];
  const endpoint = createMcpEndpoint({ projectDir: dir, log: (text) => logged.push(text), now: () => new Date("2026-03-04T05:06:07.000Z") });
  const ask = async (message: Obj): Promise<Obj> => JSON.parse((await endpoint.receive(JSON.stringify({ jsonrpc: "2.0", ...message })))!);
  assert.equal(await endpoint.receive(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })), null);
  assert.equal((await ask({ id: 1.5, method: "ping" })).error.code, -32600);
  assert.equal((await ask({ id: 1, method: "ping", params: [] })).error.code, -32602);
  // An older client that asks for a version the server does not know is offered the newest legacy one.
  assert.equal((await ask({ id: 2, method: "initialize", params: { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "old\u0000\nclient", version: "1" } } })).result.protocolVersion, "2025-11-25");
  const added = await ask({ id: "a", method: "tools/call", params: { name: "add_requirement", arguments: ADD } });
  assert.deepEqual([added.id, added.result.isError, "resultType" in added.result], ["a", false, false]);
  const parsed = parseEvidence(readText(dir, evidencePath("combat.weapons")), "combat.weapons");
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.file.rules["OVERHEAT-01"]!.entered, { via: "agent", tool: "mcp.add_requirement", time: "2026-03-04T05:06:07.000Z", client: "old client 1" });
  // Evidence that cannot be read: the tool says so and the server lives.
  put(dir, { [evidencePath("combat.weapons")]: "{ not json" });
  const broken = await ask({ id: 3, method: "tools/call", params: { name: "mark_implemented", arguments: { address: LASER, tests: [{ path: "src/combat/weapons.test.ts", name: "laser damages on the firing tick" }] } } });
  assert.equal(broken.result.isError, true);
  assert.ok(logged.some((l) => l.startsWith("speckeeper mcp: mark_implemented: ")));
  assert.equal((await ask({ id: 4, method: "ping" })).result !== undefined, true);
});
