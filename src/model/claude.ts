/**
 * The live provider: headless Claude Code, `claude -p`, on the person's own
 * login, so that usage counts against their Claude subscription.
 *
 * - Billing. Claude Code prefers an API key or a cloud provider over the
 *   subscription whenever it finds one. The child therefore gets a short list
 *   of environment variables and no other: ANTHROPIC_API_KEY and everything
 *   like it is left out. Before the first request `claude auth status`, which
 *   is local, must say that a subscription login is in use, or nothing is sent.
 * - Reach. The child has no tools, no MCP servers, hooks, skills or CLAUDE.md,
 *   runs in an empty temporary directory, and is told nothing about where the
 *   project is. `@path` in the prompt stays text. It keeps no transcript.
 * - Its output is data: parsed, validated by the caller and never run.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import type { UsageReport } from "../runs/index.ts";
import { ModelError } from "./provider.ts";
import type { ModelFailure, ModelProvider } from "./provider.ts";

/** All the child gets to see of the environment. What is not here, such as any other credential, is dropped. */
const PASSED = new Set([
  "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TZ", "TMPDIR", "TEMP", "TMP",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "SystemRoot", "COMSPEC", "PATHEXT",
  "CLAUDE_CONFIG_DIR",
  // From `claude setup-token`: a subscription credential, for machines without a browser.
  "CLAUDE_CODE_OAUTH_TOKEN",
]);

const SWITCHES = {
  /** `@path` in source code would otherwise be replaced with that file's content. */
  CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
};

/** Variables that would move usage off the subscription. Dropped like all others; named so a person can be told. */
const BILLING = /^(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL|PROFILE|FEDERATION_RULE_ID)|CLAUDE_CODE_USE_\w+)$/;

/** Enough for the structured answer and a corrected second try. */
export const MAX_TURNS = 4;
/** Claude Code refuses more on stdin. */
export const MAX_PROMPT_BYTES = 10_000_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 30_000;
const KILL_AFTER_MS = 2000;

export interface ClaudeCodeOptions {
  readonly model: string;
  readonly timeoutMs: number;
  /** Kept out of the child's PATH and working directory. */
  readonly projectRoot: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

/** The arguments of a request. Nothing from the project is among them; it goes to stdin. */
export function claudeArguments(model: string, system: string, jsonSchema: Record<string, unknown>): string[] {
  return [
    "-p",
    "--output-format", "json",
    "--json-schema", JSON.stringify(jsonSchema),
    "--tools", "",
    "--disallowedTools", "mcp__*",
    "--strict-mcp-config",
    "--restricted",
    "--safe-mode",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--max-turns", String(MAX_TURNS),
    "--model", model,
    "--system-prompt", system,
  ];
}

/** Which variables present in `env` would have moved billing to an API account and are ignored. */
export const ignoredBillingVariables = (env: NodeJS.ProcessEnv = process.env): string[] =>
  Object.keys(env).filter((k) => BILLING.test(k) && env[k] !== "").sort();

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
export const isInside = (root: string, path: string): boolean => {
  const from = relative(real(root), real(path));
  return from === "" || (from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from));
};

/** The PATH without the project: a repository must not get to supply the `claude` that is run. */
export const outsidePath = (env: NodeJS.ProcessEnv, projectRoot: string): string[] =>
  (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter((d) => isAbsolute(d) && !isInside(projectRoot, d));

export function findClaude(path: readonly string[], projectRoot: string): string | null {
  for (const dir of path) {
    for (const name of process.platform === "win32" ? ["claude.exe"] : ["claude"]) {
      const file = join(dir, name);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile() && !isInside(projectRoot, file)) return file;
      } catch {
        // Not here.
      }
    }
  }
  return null;
}

/** The environment of a child `claude`: the short list, the switches, a PATH without the project, and no profiles. */
export function claudeEnvironment(source: NodeJS.ProcessEnv, path: readonly string[], noProfiles: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(source).filter(([k]) => PASSED.has(k) || k.startsWith("LC_"))),
    ...SWITCHES,
    PATH: path.join(delimiter),
    // Profiles bill a Console account. An empty directory holds none.
    ANTHROPIC_CONFIG_DIR: noProfiles,
  };
}

interface Finished {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Why it was killed; null when it ended by itself. */
  readonly stopped: "cancelled" | "timeout" | "output" | null;
}

function runChild(
  file: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly input: string; readonly timeoutMs: number; readonly signal?: AbortSignal | undefined },
): Promise<Finished> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], shell: false, windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let stopped: Finished["stopped"] = null;
    let force: NodeJS.Timeout | undefined;
    const stop = (why: NonNullable<Finished["stopped"]>): void => {
      if (stopped !== null) return;
      stopped = why;
      child.kill("SIGTERM");
      force = setTimeout(() => {
        child.kill("SIGKILL");
        // A process it left behind could hold the pipes open.
        child.stdout.destroy();
        child.stderr.destroy();
      }, KILL_AFTER_MS);
    };
    const onAbort = (): void => stop("cancelled");
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    const settle = (): void => {
      clearTimeout(timer);
      clearTimeout(force);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const collect = (into: Buffer[]) => (chunk: Buffer): void => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) stop("output");
      else into.push(chunk);
    };
    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(err));
    child.stdin.on("error", () => {}); // An early exit is reported by `close`.
    child.on("error", (e) => {
      settle();
      reject(e);
    });
    child.on("close", (code, signal) => {
      settle();
      resolve({ code, signal, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), stopped });
    });
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    child.stdin.end(options.input);
  });
}

const tokens = z.int().min(0).optional().catch(undefined);
/** The parts of `--output-format json` relied on. Unknown fields are ignored: other versions have more. */
const ResultSchema = z.looseObject({
  type: z.literal("result"),
  subtype: z.string().catch("unknown"),
  is_error: z.boolean().catch(false),
  result: z.string().optional().catch(undefined),
  structured_output: z.unknown().optional(),
  total_cost_usd: z.number().min(0).optional().catch(undefined),
  duration_api_ms: z.number().optional().catch(undefined),
  usage: z.looseObject({ input_tokens: tokens, output_tokens: tokens, cache_read_input_tokens: tokens, cache_creation_input_tokens: tokens }).optional().catch(undefined),
  modelUsage: z.record(z.string(), z.unknown()).optional().catch(undefined),
});
type Result = z.infer<typeof ResultSchema>;

function parseResult(stdout: string): Result | null {
  try {
    const value: unknown = JSON.parse(stdout);
    // With verbose output on, an array of every message.
    const result = Array.isArray(value) ? value.findLast((m) => m !== null && typeof m === "object" && m.type === "result") : value;
    return ResultSchema.safeParse(result).data ?? null;
  } catch {
    return null;
  }
}

/** Under a subscription the cost is what the tokens would cost at list price: an estimate, not a bill. */
function usageOf(result: Result): UsageReport {
  // A failure to sign in never reached the API.
  if (result.is_error && result.duration_api_ms === 0) return { requests: 0 };
  return {
    requests: 1,
    inputTokens: result.usage?.input_tokens,
    outputTokens: result.usage?.output_tokens,
    cacheReadTokens: result.usage?.cache_read_input_tokens,
    cacheWriteTokens: result.usage?.cache_creation_input_tokens,
    costUsd: result.total_cost_usd,
    costBasis: "estimated",
  };
}

const excerpt = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 300 ? `${line.slice(0, 300)}...` : line;
};

const AuthSchema = z.looseObject({ loggedIn: z.boolean(), authMethod: z.string(), apiProvider: z.string().optional() });

/** Why usage would not stay on the person's Claude plan; null when it would. Local: nothing is sent. */
export async function checkClaudeLogin(file: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal | undefined): Promise<string | null> {
  const done = await runChild(file, ["auth", "status"], { cwd, env, input: "", timeoutMs: AUTH_TIMEOUT_MS, signal });
  if (done.stopped === "cancelled") throw new ModelError("cancelled", "stopped on request");
  let status: z.infer<typeof AuthSchema> | undefined;
  try {
    status = AuthSchema.safeParse(JSON.parse(done.stdout)).data;
  } catch {
    // Handled as unknown.
  }
  if (!status) return `\`claude auth status\` gave no answer that can be read, so it is not certain that usage would stay on your Claude plan. Update Claude Code with \`claude update\`. ${excerpt(done.stderr)}`.trim();
  if (!status.loggedIn) return "Claude Code is not logged in. Run `claude auth login` with your Claude subscription, then try again.";
  const onPlan = status.authMethod === "claude.ai" || (status.authMethod === "oauth_token" && Boolean(env["CLAUDE_CODE_OAUTH_TOKEN"]));
  if (!onPlan || (status.apiProvider ?? "firstParty") !== "firstParty") {
    return `Claude Code would use ${excerpt(status.authMethod)} (${excerpt(status.apiProvider ?? "unknown provider")}), which bills an API account and not your Claude plan. Run \`claude auth login\` with your subscription, and remove apiKeyHelper from Claude Code's settings if it is set.`;
  }
  return null;
}

export function claudeCodeProvider(options: ClaudeCodeOptions): ModelProvider {
  const source = options.env ?? process.env;
  const path = outsidePath(source, options.projectRoot);
  const { model, timeoutMs } = options;
  /** Why no request may be made; null when one may. Settled once. */
  let login: string | null | undefined;

  return {
    name: "claude-code",
    model,
    send: async (request, { signal }) => {
      const cancelled = (usage?: UsageReport): ModelError => new ModelError("cancelled", "stopped on request", usage);
      if (signal?.aborted) throw cancelled();
      const size = Buffer.byteLength(request.prompt);
      if (size > MAX_PROMPT_BYTES) throw new ModelError("too-large", `the request is ${size} bytes and Claude Code takes at most ${MAX_PROMPT_BYTES}`);
      const file = findClaude(path, options.projectRoot);
      if (file === null) throw new ModelError("unavailable", "Claude Code is not installed: there is no `claude` on the PATH. See https://code.claude.com/docs/en/setup.");

      const base = mkdtempSync(join(tmpdir(), "speckeeper-model-"));
      try {
        if (isInside(options.projectRoot, base)) throw new ModelError("unavailable", "the temporary directory is inside the project; set TMPDIR to one outside it");
        const cwd = join(base, "work");
        const noProfiles = join(base, "anthropic");
        mkdirSync(cwd);
        mkdirSync(noProfiles);
        const env = claudeEnvironment(source, path, noProfiles);
        if (login === undefined) login = await checkClaudeLogin(file, cwd, env, signal);
        if (login !== null) {
          const reason = login;
          login = undefined; // Look again next time: a login may have happened since.
          throw new ModelError("unavailable", reason);
        }

        const done = await runChild(file, claudeArguments(model, request.system, request.jsonSchema), { cwd, env, input: request.prompt, timeoutMs, signal });
        if (done.stopped === "cancelled") throw cancelled({ requests: 1 });
        if (done.stopped === "timeout") throw new ModelError("unavailable", `Claude Code did not answer within ${Math.round(timeoutMs / 1000)} seconds`, { requests: 1 });
        if (done.stopped === "output") throw new ModelError("invalid-output", "Claude Code gave far more output than any response has", { requests: 1 });
        const result = parseResult(done.stdout);
        if (result === null) {
          if (done.code !== 0) {
            const how = done.code === null ? `was stopped by ${done.signal}` : `failed with exit code ${done.code}`;
            throw new ModelError("unavailable", `Claude Code ${how}: ${excerpt(done.stderr || done.stdout) || "no message"}`, { requests: 1 });
          }
          throw new ModelError("invalid-output", "Claude Code's output is not the JSON result expected", { requests: 1 });
        }
        const usage = usageOf(result);
        const fail = (kind: ModelFailure, message: string): ModelError => new ModelError(kind, message, usage);
        if (result.subtype === "error_max_structured_output_retries" || result.subtype === "error_max_turns") throw fail("invalid-output", `the model gave no answer of the required form (${result.subtype})`);
        if (result.is_error || done.code !== 0 || result.subtype !== "success") {
          throw fail("unavailable", `Claude Code failed: ${excerpt(result.result || done.stderr) || result.subtype}`);
        }
        if (result.structured_output === undefined || result.structured_output === null) {
          throw fail("invalid-output", `the model answered without structured output: ${excerpt(result.result ?? "") || "no text"}`);
        }
        // Several when Claude Code used a small model on the side; then the alias is the better name.
        const answered = Object.keys(result.modelUsage ?? {});
        return { output: result.structured_output, usage, model: answered.length === 1 ? answered[0]! : null };
      } catch (e) {
        if (e instanceof ModelError) throw e;
        throw new ModelError("unavailable", `Claude Code could not be run: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        rmSync(base, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  };
}
