/**
 * A stand-in for the `claude` executable. It answers as told and records how
 * it was called. Put `path` on the PATH given to `openModel`.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { folder } from "./temp.ts";

export interface FakeAnswer {
  /** What `claude auth status` prints. Default: logged in with a claude.ai subscription. */
  readonly auth?: unknown;
  /** `structured_output` of the result. */
  readonly output?: unknown;
  /** Other fields of the result, over the usual ones. */
  readonly result?: Record<string, unknown>;
  /** Printed instead of a result. */
  readonly stdout?: string;
  readonly stderr?: string;
  readonly code?: number;
  /** Never answers; with `stubborn` it ignores SIGTERM too. */
  readonly hang?: boolean;
  readonly stubborn?: boolean;
}

export interface FakeCall {
  readonly argv: string[];
  readonly stdin: string;
  readonly env: Record<string, string>;
  readonly cwd: string;
  readonly files: string[];
}

const SCRIPT = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const home = path.dirname(fs.realpathSync(__filename));
const answer = JSON.parse(fs.readFileSync(path.join(home, "answer.json"), "utf8"));
const argv = process.argv.slice(2);
if (argv[0] === "auth") {
  fs.appendFileSync(path.join(home, "auth.log"), "1");
  process.stdout.write(typeof answer.auth === "string" ? answer.auth : JSON.stringify(answer.auth ?? { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" }));
} else {
  if (answer.stubborn) process.on("SIGTERM", () => {});
  const stdin = fs.readFileSync(0, "utf8");
  fs.appendFileSync(path.join(home, "calls.log"), JSON.stringify({ argv, stdin, env: process.env, cwd: process.cwd(), files: fs.readdirSync("."), pid: process.pid }) + "\\n");
  if (answer.hang) setInterval(() => {}, 1000);
  else {
    process.stderr.write(answer.stderr ?? "");
    process.stdout.write(answer.stdout ?? JSON.stringify({
      type: "result", subtype: "success", is_error: false, duration_api_ms: 900, num_turns: 2, result: "", total_cost_usd: 0.0123,
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
      modelUsage: { "claude-sonnet-5-6": {} }, structured_output: answer.output, ...answer.result,
    }));
    process.exitCode = answer.code ?? 0;
  }
}
`;

export class FakeClaude {
  readonly dir = folder();
  readonly env: NodeJS.ProcessEnv;

  constructor(answer: FakeAnswer, env: NodeJS.ProcessEnv = {}) {
    mkdirSync(join(this.dir, "bin"));
    writeFileSync(join(this.dir, "bin/claude"), SCRIPT);
    chmodSync(join(this.dir, "bin/claude"), 0o755);
    this.answer(answer);
    this.env = { HOME: this.dir, PATH: [join(this.dir, "bin"), process.env["PATH"]].join(delimiter), ...env };
  }

  answer(answer: FakeAnswer): void {
    writeFileSync(join(this.dir, "bin/answer.json"), JSON.stringify(answer));
  }

  #log(name: string): string {
    const file = join(this.dir, "bin", name);
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  }

  /** The model requests it got. */
  get calls(): (FakeCall & { pid: number })[] {
    return this.#log("calls.log").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
  }

  get authChecks(): number {
    return this.#log("auth.log").length;
  }
}
