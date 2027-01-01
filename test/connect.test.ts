/** Connecting Claude Code. Every home folder and every `claude` here is a stand-in in a temporary directory. */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { claudeConnector } from "../src/connect/index.ts";
import type { ClaudeConnector } from "../src/connect/index.ts";
import { LAUNCHER } from "../src/server/static.ts";
import { folder, put, readText, tree } from "./temp.ts";

/** Does what `claude mcp add --scope user <name> -- <command> <args>` does to the settings, or fails as told. */
const CLAUDE = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), home = process.env.HOME;
fs.appendFileSync(path.join(home, "calls"), JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
if (fs.existsSync(path.join(home, "fail"))) { console.error("settings are locked"); process.exit(1); }
const file = path.join(home, ".claude.json");
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const [, , , , name, , command, ...rest] = args;
all.mcpServers = { ...all.mcpServers, [name]: { type: "stdio", command, args: rest, env: {} } };
fs.writeFileSync(file, JSON.stringify(all));
`;

function user(options: { readonly claude?: boolean } = {}): { home: string; connector: ClaudeConnector; calls: () => { args: string[]; cwd: string }[]; settings: () => { mcpServers: Record<string, unknown> } } {
  const home = realpathSync(folder());
  const bin = join(home, "bin");
  mkdirSync(bin);
  if (options.claude !== false) {
    writeFileSync(join(bin, "claude"), CLAUDE);
    chmodSync(join(bin, "claude"), 0o755);
  }
  return {
    home,
    connector: claudeConnector({ HOME: home, PATH: [bin, dirname(process.execPath)].filter((d) => d === bin || !existsSync(join(d, "claude"))).join(delimiter) }),
    calls: () => (existsSync(join(home, "calls")) ? readText(home, "calls").trim().split("\n").map((l) => JSON.parse(l)) : []),
    settings: () => JSON.parse(readText(home, ".claude.json")),
  };
}

async function init(dir: string, claudeCode: ClaudeConnector, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(["init", ...argv], { cwd: dir, stdout: (t) => (out += t), stderr: (t) => (err += t), claudeCode });
  return { code, out, err };
}

const states = (c: { parts: readonly { name: string; state: string }[] }): string[] => c.parts.map((p) => `${p.name} ${p.state}`);
const ENTRY = { type: "stdio", command: "node", args: [LAUNCHER, "mcp"], env: {} };

test("CONNECT-01: init registers the server for the user and links both skills, and says so", async () => {
  const u = user();
  const dir = realpathSync(folder({ "a.ts": "1\n" }));
  const { code, out, err } = await init(dir, u.connector);
  assert.equal(code, 0);
  assert.equal(err, "");
  assert.deepEqual(u.calls(), [{ args: ["mcp", "add", "--scope", "user", "speckeeper", "--", "node", LAUNCHER, "mcp"], cwd: u.home }]);
  for (const name of ["spec-plan", "spec-build", "spec-read"]) {
    assert.match(readFileSync(join(u.home, ".claude/skills", name, "SKILL.md"), "utf8"), new RegExp(`^---\\nname: ${name}\\n`));
    assert.ok(out.includes(`skill ${name}, in ${join(u.home, ".claude/skills", name)}`));
  }
  assert.ok(out.includes(`MCP server speckeeper, in ${join(u.home, ".claude.json")}`));
  assert.deepEqual(Object.keys(tree(dir)).sort(), [".gitignore", ".speckeeper/project.toml", "a.ts"], "nothing about Claude Code is put in the project");
});

test("CONNECT-02: init run again adds only what is missing", async () => {
  const u = user();
  const dir = folder();
  await init(dir, u.connector);
  const again = await init(dir, u.connector);
  assert.match(again.out, /already set up[^]*Claude Code is connected\./);
  assert.equal(u.calls().length, 1);

  // A project from before: the server is there, the skills are not.
  const half = user();
  put(half.home, { ".claude.json": JSON.stringify({ theme: "dark", mcpServers: { speckeeper: ENTRY } }) });
  const repaired = JSON.parse((await init(dir, half.connector, "--json")).out);
  assert.deepEqual(states(repaired.claudeCode), ["speckeeper connected", "spec-plan added", "spec-build added", "spec-read added"]);
  assert.deepEqual(half.calls(), []);
});

test("CONNECT-03: another server or skill of the same name is kept and reported, and init still succeeds", async () => {
  const u = user();
  const other = JSON.stringify({ mcpServers: { speckeeper: { command: "node", args: ["/elsewhere/speckeeper.js", "mcp"] } } });
  put(u.home, { ".claude.json": other, ".claude/skills/spec-plan/SKILL.md": "mine\n" });
  symlinkSync(join(u.home, "gone"), join(u.home, ".claude/skills/spec-build"));
  const { code, err } = await init(folder(), u.connector);
  assert.equal(code, 0);
  assert.match(err, /MCP server speckeeper is not connected: another MCP server/);
  assert.match(err, /skill spec-plan is not connected: there is another skill/);
  assert.match(err, /skill spec-build is not connected: there is a link here that leads nowhere/);
  assert.equal(readText(u.home, ".claude.json"), other);
  assert.equal(readText(u.home, ".claude/skills/spec-plan/SKILL.md"), "mine\n");
  assert.equal(readlinkSync(join(u.home, ".claude/skills/spec-build")), join(u.home, "gone"));
  assert.deepEqual(u.calls(), []);

  // Settings that cannot be read are not a reason to write them anew.
  const broken = user();
  put(broken.home, { ".claude.json": "{ not json" });
  assert.match((await init(folder(), broken.connector)).err, /settings cannot be read/);
  assert.equal(readText(broken.home, ".claude.json"), "{ not json");
  assert.deepEqual(broken.calls(), []);
});

test("CONNECT-04: --dry-run lists what would be connected and --no-connect leaves Claude Code alone; neither changes it", async () => {
  const u = user();
  const before = tree(u.home);
  const dry = await init(folder(), u.connector, "--dry-run");
  assert.match(dry.out, /Would connect Claude Code[^]*MCP server speckeeper[^]*skill spec-plan[^]*skill spec-build/);
  const without = await init(folder(), u.connector, "--no-connect");
  assert.equal(without.code, 0);
  assert.doesNotMatch(without.out, /Claude Code/);
  assert.deepEqual(tree(u.home), before);
});

test("CONNECT-05: without Claude Code, or when registering fails, the project is set up and the person is told what to run", async () => {
  const none = user({ claude: false });
  const bare = await init(folder(), none.connector);
  assert.equal(bare.code, 0);
  assert.match(bare.out, /Claude Code was not found/);
  assert.equal(existsSync(join(none.home, ".claude")), false);

  // Its settings folder is there, its command is not on the PATH.
  mkdirSync(join(none.home, ".claude"));
  const linked = await init(folder(), none.connector);
  assert.match(linked.err, /not on the PATH.*claude mcp add --scope user speckeeper -- node /);
  assert.match(linked.out, /skill spec-plan/);

  const failing = user();
  put(failing.home, { fail: "" });
  const dir = folder();
  const failed = await init(dir, failing.connector);
  assert.equal(failed.code, 0);
  assert.match(failed.err, /could not be added: settings are locked\. Register the server yourself: claude mcp add/);
  assert.ok(existsSync(join(dir, ".speckeeper/project.toml")));
});

test("a project cannot supply the claude that is run", async () => {
  const home = realpathSync(folder());
  const dir = realpathSync(folder());
  put(dir, { "bin/claude": CLAUDE });
  chmodSync(join(dir, "bin/claude"), 0o755);
  const connection = await claudeConnector({ HOME: home, PATH: join(dir, "bin") }).connect(dir);
  assert.deepEqual(connection, { found: false, parts: [] });
  assert.equal(existsSync(join(home, "calls")), false);
});
