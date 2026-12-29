/**
 * What the README's acceptance tests need: the real CLI, started as a person
 * starts it (`node bin/speckeeper.js`), in temporary projects built from
 * fixtures/, and the real `speckeeper serve` reached over HTTP as its page
 * reaches it.
 *
 * Nothing here can reach a model, the owner's registry or their Claude Code:
 * every child gets a temporary HOME and SPECKEEPER_HOME, and a PATH on which
 * `claude` is a stand-in that records that it was called and fails.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after } from "node:test";
import { PROJECT_ROOT } from "../helpers.ts";
import { commitAll, git } from "../temp.ts";

export const BIN = join(PROJECT_ROOT, "bin/speckeeper.js");
export const fixturePath = (path: string): string => join(PROJECT_ROOT, "fixtures", path);
export const fixtureText = (path: string): string => readFileSync(fixturePath(path), "utf8");

export const SPEC = "specs/combat/weapons.md";
export const EVIDENCE = ".speckeeper/evidence/combat.weapons.json";
export const LASER = "combat.weapons#LASER-01";
export const HIT = "combat.weapons#HIT-01";
export const AUTOCANNON = "combat.weapons#AUTOCANNON-01";
export const DOCUMENT_RESPONSE = fixturePath("document/response.json");
export const FABRICATED_RESPONSE = fixturePath("document/response-fabricated.json");
export const DRIFT_RESPONSE = fixturePath("drift/response.json");
export const PATCH = fixturePath("drift/change.patch");

const temps: string[] = [];
const children = new Set<ChildProcess>();
after(async () => {
  await Promise.all([...children].map(stop));
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function temporary(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

function stop(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const kill = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(kill);
      children.delete(child);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(path.dirname(fs.realpathSync(__filename)), "..", "claude-calls.log"), JSON.stringify(argv.slice(0, 2)) + "\\n");
if (argv[0] === "auth") process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" }));
else { process.stderr.write("the provider is unreachable (acceptance test stand-in)\\n"); process.exitCode = 1; }
`;

/** One machine as the tool sees it: a home, a registry directory and a `claude` that only fails. */
export interface Sandbox {
  readonly home: string;
  /** SPECKEEPER_HOME: the registry and the workspace's secret. */
  readonly registry: string;
  readonly env: NodeJS.ProcessEnv;
  /** Every time `claude` was started: `["auth","status"]` or the first arguments of a request. Empty when no provider was contacted. */
  readonly claudeCalls: () => string[][];
}

export function sandbox(): Sandbox {
  const home = temporary("speckeeper-accept-home-");
  mkdirSync(join(home, "bin"));
  mkdirSync(join(home, "registry"));
  writeFileSync(join(home, "bin/claude"), FAKE_CLAUDE);
  chmodSync(join(home, "bin/claude"), 0o755);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    // Not the test runner's own variables, nothing of SpecKeeper's, and no credential.
    if (/^(NODE_TEST_CONTEXT|NODE_OPTIONS|SPECKEEPER_.*|ANTHROPIC_.*|CLAUDE_.*)$/.test(key)) continue;
    env[key] = value;
  }
  env["HOME"] = home;
  env["SPECKEEPER_HOME"] = join(home, "registry");
  env["PATH"] = [join(home, "bin"), env["PATH"] ?? ""].join(delimiter);
  env["GIT_CONFIG_GLOBAL"] = "/dev/null";
  env["GIT_CONFIG_NOSYSTEM"] = "1";
  return {
    home,
    registry: env["SPECKEEPER_HOME"],
    env,
    claudeCalls: () => {
      const log = join(home, "claude-calls.log");
      return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as string[]) : [];
    },
  };
}

export interface CliResult {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

/** Runs `speckeeper <argv>` in `cwd` as a process of its own. `replay` names the recorded response to answer from. */
export function cli(box: Sandbox, cwd: string, argv: readonly string[], options: { replay?: string } = {}): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...argv], {
      cwd,
      env: { ...box.env, ...(options.replay === undefined ? {} : { SPECKEEPER_REPLAY: options.replay }) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.add(child);
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
    child.once("error", reject);
    child.once("close", (code, signal) => {
      children.delete(child);
      if (code === null) reject(new Error(`speckeeper ${argv.join(" ")} was killed by ${signal}\n${err}`));
      else resolve({ code, out, err });
    });
  });
}

/** `cli`, required to exit zero; the failure names the command and shows what it printed. */
export async function ok(box: Sandbox, cwd: string, argv: readonly string[], options: { replay?: string } = {}): Promise<CliResult> {
  const result = await cli(box, cwd, argv, options);
  if (result.code !== 0) throw new Error(`speckeeper ${argv.join(" ")} exited ${result.code}\n--- stdout\n${result.out}\n--- stderr\n${result.err}`);
  return result;
}

/** fixtures/repo copied into a temporary Git repository on `main` and committed. */
export function fixtureRepository(): string {
  const dir = temporary("speckeeper-accept-");
  cpSync(fixturePath("repo"), dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commitAll(dir);
  return dir;
}

/** Gate 1 step 1: the fixture repository after `init` and `document src/combat --yes`. */
export async function documented(box: Sandbox): Promise<string> {
  const dir = fixtureRepository();
  await ok(box, dir, ["init", "--no-connect"]);
  await ok(box, dir, ["document", "src/combat", "--yes"], { replay: DOCUMENT_RESPONSE });
  return dir;
}

/** Gate 2's start: gate 1's specs committed, LASER-01 confirmed or not, and `sync` run once for the baseline. */
export async function synced(box: Sandbox, label: "observed" | "confirmed"): Promise<string> {
  const dir = await documented(box);
  if (label === "confirmed") await ok(box, dir, ["confirm", LASER]);
  commitAll(dir);
  await ok(box, dir, ["sync"]);
  return dir;
}

/** Applies fixtures/drift/change.patch and commits it. */
export function commitPatch(dir: string): string {
  git(dir, "apply", PATCH);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "delay laser damage by one tick");
  return git(dir, "rev-parse", "HEAD").trim();
}

/** Every file below `dir` that is committed or would be: without .git and .speckeeper/local/. */
export { tree } from "../temp.ts";

export interface Workspace {
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  readonly projectId: string;
  /** GET a route of the project (`/api/inbox`) or of the server, signed in. */
  readonly get: (route: string) => Promise<{ status: number; body: any }>;
  /** POST as the page does: session cookie, own Origin, CSRF token, JSON. `headers` replace those; undefined leaves one out. */
  readonly post: (route: string, body: unknown, headers?: Record<string, string | undefined>) => Promise<{ status: number; body: any }>;
  /** A request with no session at all. */
  readonly raw: (path: string, init?: RequestInit) => Promise<Response>;
  readonly stop: () => Promise<void>;
}

const GLOBAL = new Set(["/api/session", "/api/projects", "/api/mutations/noop"]);

/**
 * Starts `speckeeper serve --port 0 --no-open --json` in `cwd` and signs in the
 * way the page does: the secret from the link's fragment, exchanged for the
 * session cookie, then the CSRF token from the session.
 */
export async function serve(box: Sandbox, cwd: string, options: { replay?: string } = {}): Promise<Workspace> {
  const child = spawn(process.execPath, [BIN, "serve", "--port", "0", "--no-open", "--json"], {
    cwd,
    env: { ...box.env, ...(options.replay === undefined ? {} : { SPECKEEPER_REPLAY: options.replay }) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let err = "";
  child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
  const line = await new Promise<string>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`serve printed nothing in 30 s\n${err}`)), 30_000);
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out += d;
      const end = out.indexOf("\n");
      if (end >= 0) {
        clearTimeout(timer);
        resolve(out.slice(0, end));
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`serve exited ${code} before it was ready\n${out}\n${err}`));
    });
  });
  const started = JSON.parse(line) as { ok: boolean; url: string; port: number; running: boolean; project: { id: string } | null; registry: string };
  if (!started.ok || started.running || started.project === null) throw new Error(`serve did not start a server of its own for the project: ${line}`);
  if (!started.registry.startsWith(box.registry)) throw new Error(`serve used the registry ${started.registry}, not the temporary one`);
  const origin = `http://127.0.0.1:${started.port}`;
  const token = /#token=([\w-]+)/.exec(started.url)?.[1];
  if (token === undefined) throw new Error(`no secret in ${started.url}`);

  const login = await fetch(`${origin}/api/session`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ token }) });
  if (!login.ok) throw new Error(`signing in failed: ${login.status} ${await login.text()}`);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0]!;
  const { csrfToken } = (await login.json()) as { csrfToken: string };

  const projectId = started.project.id;
  const url = (route: string): string => origin + (GLOBAL.has(route.split("?", 1)[0]!) || route.startsWith("/api/p/") ? route : `/api/p/${projectId}${route.slice("/api".length)}`);
  const answer = async (res: Response): Promise<{ status: number; body: any }> => {
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return { status: res.status, body: text };
    }
  };
  return {
    origin,
    projectId,
    get: async (route) => answer(await fetch(url(route), { headers: { cookie } })),
    post: async (route, body, headers = {}) => {
      const merged = Object.fromEntries(
        Object.entries({ cookie, origin, "content-type": "application/json", "x-speckeeper-csrf": csrfToken, ...headers }).filter(([, v]) => v !== undefined),
      ) as Record<string, string>;
      return answer(await fetch(url(route), { method: "POST", headers: merged, body: JSON.stringify(body) }));
    },
    raw: (path, init) => fetch(origin + path, init),
    stop: () => stop(child),
  };
}

/** Waits until `look` gives something, asking every 100 ms. */
export async function until<T>(what: string, look: () => Promise<T | null | undefined | false>, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
