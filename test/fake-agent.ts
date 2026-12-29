/**
 * A stand-in for `claude` as `speckeeper describe` starts it, so that no test
 * ever starts the real one or sends anything to a model. It follows a script:
 * connects to the MCP server named in `--mcp-config`, makes the tool calls it
 * is told to, edits spec files directly where told, and prints what Claude
 * Code prints with `--output-format stream-json`.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { folder } from "./temp.ts";

export type AgentStep =
  | { readonly call: string; readonly args?: Record<string, unknown> }
  /** A direct file edit, as Edit does: one replacement. */
  | { readonly edit: string; readonly find: string; readonly replace: string };

export interface AgentScript {
  readonly auth?: unknown;
  readonly steps?: readonly AgentStep[];
  /** After the steps, waits to be stopped. */
  readonly hang?: boolean;
  /** Says the MCP server did not connect, and does nothing. */
  readonly noServer?: boolean;
  readonly result?: Record<string, unknown>;
}

const SCRIPT = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process"), readline = require("node:readline");
const home = path.dirname(fs.realpathSync(__filename));
const script = JSON.parse(fs.readFileSync(path.join(home, "script.json"), "utf8"));
const argv = process.argv.slice(2);
const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
// Never outlives its test: it ends by itself after a minute whatever happens.
setTimeout(() => process.exit(3), 60000).unref();
if (argv[0] === "auth") {
  process.stdout.write(JSON.stringify(script.auth ?? { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" }));
} else (async () => {
  const stdin = fs.readFileSync(0, "utf8");
  fs.appendFileSync(path.join(home, "calls.log"), JSON.stringify({ argv, stdin, env: process.env, cwd: process.cwd() }) + "\\n");
  const config = JSON.parse(argv[argv.indexOf("--mcp-config") + 1]).mcpServers.speckeeper;
  say({ type: "system", subtype: "init", mcp_servers: [{ name: "speckeeper", status: script.noServer ? "failed" : "connected" }] });
  if (script.noServer) return void setTimeout(() => {}, 30000);
  const server = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ["pipe", "pipe", "inherit"] });
  process.on("SIGTERM", () => { server.kill(); process.exit(143); });
  const waiting = new Map();
  readline.createInterface({ input: server.stdout }).on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let next = 1;
  const request = (method, params) => new Promise((done) => { const id = next++; waiting.set(id, done); server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n"); });
  await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-code", version: "fake" } });
  const results = [];
  for (const step of script.steps ?? []) {
    if (step.call) {
      say({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__speckeeper__" + step.call, input: step.args ?? {} }] } });
      const answer = await request("tools/call", { name: step.call, arguments: step.args ?? {} });
      results.push({ call: step.call, isError: answer.result?.isError === true, text: answer.result?.content?.[0]?.text ?? JSON.stringify(answer.error) });
    } else {
      const file = path.join(process.cwd(), step.edit);
      say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: file } }] } });
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(step.find, step.replace));
    }
  }
  fs.writeFileSync(path.join(home, "results.json"), JSON.stringify(results));
  if (script.hang) return void setTimeout(() => {}, 30000);
  server.stdin.end();
  await new Promise((done) => server.on("close", done));
  say({
    type: "result", subtype: "success", is_error: false, duration_api_ms: 900, num_turns: 7, result: "I wrote the documents.", total_cost_usd: 1.25,
    usage: { input_tokens: 100, output_tokens: 200, cache_read_input_tokens: 300, cache_creation_input_tokens: 400 },
    permission_denials: [], ...script.result,
  });
})();
`;

export class FakeAgent {
  readonly dir = folder();
  /** The whole environment to give `describeProject`: this `claude` comes first on its PATH. */
  readonly env: NodeJS.ProcessEnv;

  constructor(script: AgentScript, env: NodeJS.ProcessEnv = {}) {
    mkdirSync(join(this.dir, "bin"));
    writeFileSync(join(this.dir, "bin/claude"), SCRIPT);
    chmodSync(join(this.dir, "bin/claude"), 0o755);
    writeFileSync(join(this.dir, "bin/script.json"), JSON.stringify(script));
    this.env = { HOME: this.dir, PATH: [join(this.dir, "bin"), process.env["PATH"]].join(delimiter), ...env };
  }

  #read(name: string): string {
    const file = join(this.dir, "bin", name);
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  }

  /** How it was started, once per start. */
  get calls(): { argv: string[]; stdin: string; env: Record<string, string>; cwd: string }[] {
    return this.#read("calls.log").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
  }

  /** What each tool call answered. */
  get results(): { call: string; isError: boolean; text: string }[] {
    const text = this.#read("results.json");
    return text === "" ? [] : JSON.parse(text);
  }
}
