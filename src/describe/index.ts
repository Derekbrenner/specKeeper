/**
 * `speckeeper describe`: the documentation job. A headless Claude Code agent
 * is started in the project folder with the playbook as its task and this
 * project's SpecKeeper MCP server as its only server, and writes the
 * specification by itself.
 *
 * What it can do is fixed on its command line, never by the person's Claude
 * Code configuration, which is neither read nor changed:
 *
 * - Tools: Read, Glob, Grep, Edit and Write, and the SpecKeeper tools. No
 *   shell, no network tools, no other MCP server, no skills, hooks or
 *   CLAUDE.md, and no transcript kept.
 * - Reading: files in the project folder only (`--restricted`), less what
 *   `deny` rules name: the project's `exclude` globs, what Git ignores, files
 *   that look like secrets, `.git/` and SpecKeeper's local folder.
 * - Writing: Markdown under the spec root with Edit and Write, and whatever
 *   the SpecKeeper tools write. `.speckeeper/` is denied to the file tools.
 *
 * Unlike `document` and `sync`, which send chosen and redacted excerpts, the
 * agent chooses what to read, and what it reads is sent as it is. That is
 * said, and approved, before it starts.
 *
 * The job is one run. It holds the project's lock and lends it to its MCP
 * server, whose tool calls are runs of their own under the same lock; when
 * the agent is done, direct edits it left unreconciled are adopted, as the
 * agent's: an edit that took `{observed}` or `{disputed}` off a rule is not,
 * and the job then ends as failed and names the rule for a person to decide.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { adoptEdits, checkProject, listDocuments } from "../authoring/index.ts";
import type { AdoptReport } from "../authoring/index.ts";
import { openRepository, runGit } from "../git/index.ts";
import { playbookTask } from "../guide/index.ts";
import { checkClaudeLogin, claudeEnvironment, findClaude, ignoredBillingVariables, isInside, outsidePath } from "../model/index.ts";
import { DEFAULT_MODEL, findConfiguredRoot, isExcluded, loadProject } from "../project/index.ts";
import { initProject } from "../project/init.ts";
import type { Project } from "../project/index.ts";
import { REGISTRY_ENV } from "../server/registry.ts";
import { listRuns, withRun } from "../runs/index.ts";
import type { RunAgent, UsageReport } from "../runs/index.ts";

/** The model when neither `--model` nor `[model]` in project.toml names one (MODEL-01). */
export const DESCRIBE_MODEL = DEFAULT_MODEL;
export const DESCRIBE_SERVER = "speckeeper";
/** Enough for a project of some size; a run that needs more has lost its way. */
export const DESCRIBE_MAX_TURNS = 400;
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;
const KILL_AFTER_MS = 2000;
const CANCEL_POLL_MS = 500;
/** Above this many, ignored or excluded files are denied by pattern only, not also one by one. */
const MAX_LITERAL_DENIES = 400;
/** The parent's lock, lent to the MCP server it starts. Read by `speckeeper mcp`. */
export const PARENT_LOCK_ENV = "SPECKEEPER_PARENT_LOCK";

/** Files that are denied whatever the project says, by name. Relative to the project folder, in Claude Code's rule syntax. */
export const SECRET_PATTERNS: readonly string[] = [
  "**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/*.keystore", "**/id_rsa*", "**/id_ed25519*", "**/id_ecdsa*",
  "**/.npmrc", "**/.netrc", "**/.pypirc", "**/credentials", "**/credentials.*", "**/secrets.*", "**/*.secret", "**/.aws/**", "**/.ssh/**", "**/.gnupg/**",
];
const SECRET_NAME = /(?:^|\/)(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|keystore|secret)|id_(?:rsa|ed25519|ecdsa)[^/]*|\.npmrc|\.netrc|\.pypirc|credentials(?:\.[^/]*)?|secrets\.[^/]*)$|(?:^|\/)\.(?:aws|ssh|gnupg)\//;

/** What the user's turn says: the playbook, then what is particular to working alone. */
export function describePrompt(specRoot = "specs", focus = ""): string {
  return playbookTask(
    [
      "You are working by yourself: nobody can answer a question, so decide, and put what a person must settle into open questions.",
      `You have Read, Glob and Grep for the project, Edit and Write for Markdown under ${specRoot}/ only, and the SpecKeeper tools. There is no shell: the project is already set up.`,
      "Some files are withheld on purpose (secrets, ignored and excluded files); do not try to get around a refusal.",
      "Record the domain model with record_domain right after reading the code, before any feature document, write the rules in its names, and point to them by address from its invariants and transitions once they exist; never move a rule into the domain document.",
      "Finish with adopt_edits and check_spec, then give the report of step 8 as your last message.",
      ...(focus === "" ? [] : [`Pay particular attention to: ${focus}`]),
    ].join(" "),
  );
}

export interface Reach {
  /** Files the agent may read, relative to the project folder. */
  readonly readable: readonly string[];
  readonly excluded: readonly string[];
  readonly ignored: readonly string[];
  readonly secretLooking: readonly string[];
  /** `deny` rules given to Claude Code. */
  readonly deny: readonly string[];
  /** What is not enforced, in plain words. */
  readonly notEnforced: readonly string[];
}

const rule = (tool: string, pattern: string): string => `${tool}(./${pattern})`;

/** Which files the agent can read and which rules keep it from the rest. Reads names only, never content. */
export async function reachOf(project: Project): Promise<Reach> {
  const repository = await openRepository(project.projectRoot);
  const notEnforced: string[] = [];
  let files: string[] = [];
  let ignored: string[] = [];
  if (repository) {
    const list = async (...args: string[]): Promise<string[]> => ((await runGit(project.projectRoot, ["ls-files", "-z", ...args]))?.stdout ?? "").split("\0").filter((p) => p !== "");
    files = await list("--cached", "--others", "--exclude-standard");
    // Whole ignored directories come as one entry ending in "/".
    ignored = await list("--others", "--ignored", "--exclude-standard", "--directory");
  } else {
    notEnforced.push("The project folder is not in a Git repository, so which files Git ignores is not known and none of them is withheld on that ground.");
  }
  const local = (p: string): boolean => p === ".git" || p.startsWith(".git/") || p.startsWith(".speckeeper/local/");
  const excluded = files.filter((p) => isExcluded(project, p));
  const secretLooking = files.filter((p) => SECRET_NAME.test(p) && !isExcluded(project, p));
  const readable = files.filter((p) => !isExcluded(project, p) && !SECRET_NAME.test(p) && !local(p));
  const deny = new Set<string>([rule("Read", ".git/**"), rule("Read", ".speckeeper/local/**"), rule("Edit", ".speckeeper/**"), ...SECRET_PATTERNS.map((p) => rule("Read", p))]);
  for (const glob of project.exclude) deny.add(rule("Read", glob));
  if (excluded.length <= MAX_LITERAL_DENIES) for (const p of excluded) deny.add(rule("Read", p));
  if (ignored.length <= MAX_LITERAL_DENIES) for (const p of ignored) deny.add(rule("Read", p.endsWith("/") ? `${p}**` : p));
  else notEnforced.push(`Git ignores more than ${MAX_LITERAL_DENIES} entries here, too many to name one by one, so ignored files are not withheld. Add what must not be read to \`exclude\` in .speckeeper/project.toml.`);
  if (project.exclude.length > 0 && excluded.length > MAX_LITERAL_DENIES) notEnforced.push("The `exclude` globs are passed to Claude Code as they are written. Its pattern rules are close to SpecKeeper's but not the same, so an unusual glob may withhold less than it does elsewhere.");
  notEnforced.push(
    "Secrets inside files the agent may read are not replaced: what it reads goes to the model as it is. `document` and `sync` redact; this job does not.",
    "Files that look like secrets are told by name only (.env, keys, credentials files). A secret in a file with an ordinary name is read like any other.",
    "A file created after this list was made, in a folder that is not withheld, can be read.",
  );
  return { readable, excluded, ignored, secretLooking, deny: [...deny], notEnforced };
}

export interface Invocation {
  readonly args: readonly string[];
  /** The same with the MCP server's configuration, which holds the lock token, replaced by a placeholder: safe to show and record. */
  readonly shown: readonly string[];
}

export interface InvocationInput {
  readonly model: string;
  readonly projectRoot: string;
  readonly specRoot: string;
  readonly deny: readonly string[];
  /** Environment of the MCP server, beyond what the agent's own gives it. */
  readonly serverEnv: Readonly<Record<string, string>>;
}

/** The arguments of the agent. The task goes to stdin. */
export function describeArguments(input: InvocationInput): Invocation {
  const main = fileURLToPath(new URL("../cli/main.ts", import.meta.url));
  const server = { command: process.execPath, args: [main, "mcp", "--project", input.projectRoot, "--only"] };
  const config = (env: Record<string, string>): string => JSON.stringify({ mcpServers: { [DESCRIBE_SERVER]: { ...server, env } } });
  const build = (mcp: string): string[] => [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--model", input.model,
    "--max-turns", String(DESCRIBE_MAX_TURNS),
    "--mcp-config", mcp,
    "--strict-mcp-config",
    "--restricted",
    "--tools", "Read,Glob,Grep,Edit,Write",
    "--allowedTools", "Read", "Glob", "Grep", `Edit(./${input.specRoot}/**/*.md)`, `Write(./${input.specRoot}/**/*.md)`, `mcp__${DESCRIBE_SERVER}`,
    "--settings", JSON.stringify({ permissions: { deny: input.deny } }),
    "--permission-mode", "dontAsk",
    "--permission-prompts", "none",
    "--disable-slash-commands",
    "--no-session-persistence",
  ];
  return { args: build(config({ ...input.serverEnv })), shown: build(config(Object.fromEntries(Object.keys(input.serverEnv).map((k) => [k, "..."])))) };
}

export interface DescribeOptions {
  /** Overrides `[model]` in project.toml for this run. */
  readonly model?: string | undefined;
  /** What to pay particular attention to, added to the task. */
  readonly focus?: string | undefined;
  /** Say what would happen and start nothing. */
  readonly dryRun?: boolean | undefined;
  /** Approves what is shown. Without it, and without `yes`, nothing is started. */
  readonly approve?: ((statement: string) => Promise<boolean>) | undefined;
  readonly yes?: boolean | undefined;
  /** Called with the statement when `yes` approves it unasked, before anything is started: `yes` skips the question, not what is said (PRV-09). */
  readonly announce?: ((statement: string) => void) | undefined;
  /** Called once the job is approved and the project is set up, before the agent starts. */
  readonly started?: ((projectRoot: string) => void) | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  /** Called with a line for each thing the agent does. */
  readonly progress?: ((line: string) => void) | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface DescribeReport {
  readonly ok: boolean;
  readonly outcome: "done" | "dry-run" | "declined" | "unavailable" | "failed" | "cancelled";
  readonly message: string | null;
  /** What was shown for approval. */
  readonly statement: string;
  readonly invocation: readonly string[];
  readonly runId: string | null;
  readonly model: string;
  readonly turns: number | null;
  readonly toolCalls: Readonly<Record<string, number>>;
  readonly refused: readonly string[];
  readonly usage: UsageReport | null;
  /** The agent's last message: its own account of what it wrote. */
  readonly account: string | null;
  /** Documents in the spec when it ended, with their rule counts. */
  readonly documents: readonly { readonly id: string; readonly path: string; readonly kind: string; readonly rules: number }[];
  readonly decisions: number;
  readonly openQuestions: number;
  readonly checkErrors: number;
  readonly advice: readonly string[];
  readonly adopted: AdoptReport | null;
}

function statementOf(project: Project, reach: Reach, model: string, setUp: boolean, ignoredBilling: readonly string[]): string {
  const sample = (list: readonly string[], n = 12): string => (list.length === 0 ? "none" : list.slice(0, n).join(", ") + (list.length > n ? `, and ${list.length - n} more` : ""));
  return [
    `speckeeper describe starts Claude Code by itself in ${project.projectRoot}, with the model ${model}, on your Claude plan.`,
    "",
    "What the agent can do:",
    `  Read     any file in this folder that is not withheld below: ${reach.readable.length} file${reach.readable.length === 1 ? "" : "s"} now (${sample(reach.readable, 8)}).`,
    "           What it reads is sent to the model as it is, without redaction.",
    `  Write    Markdown files under ${project.specRoot}/, and the specification through SpecKeeper's tools.`,
    "  Nothing else: no shell, no network tools, no other MCP server, no files outside this folder, no transcript kept.",
    "",
    "Withheld from it:",
    `  excluded in project.toml (${reach.excluded.length}): ${sample(reach.excluded)}`,
    `  ignored by Git (${reach.ignored.length}): ${sample(reach.ignored)}`,
    `  secret by name (${reach.secretLooking.length}): ${sample(reach.secretLooking)}`,
    "  .git/, .speckeeper/local/",
    "",
    "Not enforced:",
    ...reach.notEnforced.map((n) => `  - ${n}`),
    ...(setUp ? [] : ["", "This folder is not set up for SpecKeeper yet; .speckeeper/project.toml will be created first."]),
    ...(ignoredBilling.length === 0 ? [] : ["", `Ignored, so that usage stays on your plan: ${ignoredBilling.join(", ")}.`]),
    "",
  ].join("\n");
}

const tokens = z.int().min(0).optional().catch(undefined);
const EventSchema = z.looseObject({
  type: z.string(),
  subtype: z.string().optional().catch(undefined),
  message: z.looseObject({ content: z.array(z.looseObject({ type: z.string(), name: z.string().optional(), input: z.unknown().optional(), text: z.string().optional() })).catch([]) }).optional().catch(undefined),
  is_error: z.boolean().optional().catch(undefined),
  result: z.string().optional().catch(undefined),
  num_turns: z.int().min(0).optional().catch(undefined),
  total_cost_usd: z.number().min(0).optional().catch(undefined),
  duration_api_ms: z.number().optional().catch(undefined),
  usage: z.looseObject({ input_tokens: tokens, output_tokens: tokens, cache_read_input_tokens: tokens, cache_creation_input_tokens: tokens }).optional().catch(undefined),
  permission_denials: z.array(z.looseObject({ tool_name: z.string().catch("?"), tool_input: z.unknown().optional() })).optional().catch(undefined),
  mcp_servers: z.array(z.looseObject({ name: z.string(), status: z.string() })).optional().catch(undefined),
});
type Event = z.infer<typeof EventSchema>;

const subjectOf = (input: unknown): string => {
  const o = (input ?? {}) as Record<string, unknown>;
  for (const key of ["file_path", "path", "pattern", "id", "document", "address", "to"]) if (typeof o[key] === "string") return o[key] as string;
  return "";
};

interface AgentEnd {
  readonly result: Event | null;
  readonly code: number | null;
  readonly stderr: string;
  readonly stopped: "cancelled" | "timeout" | null;
  readonly toolCalls: Record<string, number>;
  readonly serverFailed: boolean;
}

function runAgent(file: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; input: string; timeoutMs: number; signal: AbortSignal; projectRoot: string; onCall: (name: string, subject: string, calls: Record<string, number>) => void }): Promise<AgentEnd> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], shell: false, windowsHide: true });
    const toolCalls: Record<string, number> = {};
    let result: Event | null = null;
    let serverFailed = false;
    let stopped: AgentEnd["stopped"] = null;
    let force: NodeJS.Timeout | undefined;
    let pending = "";
    let stderr = "";
    const stop = (why: NonNullable<AgentEnd["stopped"]>): void => {
      if (stopped !== null) return;
      stopped = why;
      child.kill("SIGTERM");
      force = setTimeout(() => {
        child.kill("SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
      }, KILL_AFTER_MS);
    };
    const onAbort = (): void => stop("cancelled");
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    const line = (text: string): void => {
      let event: Event | undefined;
      try {
        event = EventSchema.safeParse(JSON.parse(text)).data;
      } catch {
        return;
      }
      if (!event) return;
      if (event.type === "system" && event.subtype === "init" && event.mcp_servers && !event.mcp_servers.some((s) => s.name === DESCRIBE_SERVER && s.status === "connected")) {
        // Without its tools the agent could only edit files; that is not the job.
        serverFailed = true;
        stop("cancelled");
      }
      if (event.type === "assistant") {
        for (const part of event.message?.content ?? []) {
          if (part.type !== "tool_use" || part.name === undefined) continue;
          const name = part.name.replace(`mcp__${DESCRIBE_SERVER}__`, "");
          toolCalls[name] = (toolCalls[name] ?? 0) + 1;
          options.onCall(name, subjectOf(part.input).replace(`${options.projectRoot}/`, ""), toolCalls);
        }
      }
      if (event.type === "result") result = event;
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      pending += chunk;
      let at: number;
      while ((at = pending.indexOf("\n")) >= 0) {
        const text = pending.slice(0, at);
        pending = pending.slice(at + 1);
        if (text.trim() !== "") line(text);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 20_000) stderr += chunk;
    });
    child.stdin.on("error", () => {});
    const settle = (): void => {
      clearTimeout(timer);
      clearTimeout(force);
      options.signal.removeEventListener("abort", onAbort);
    };
    child.on("error", (e) => {
      settle();
      reject(e);
    });
    child.on("close", (code) => {
      settle();
      if (pending.trim() !== "") line(pending);
      resolve({ result, code, stderr, stopped, toolCalls, serverFailed });
    });
    options.signal.addEventListener("abort", onAbort, { once: true });
    if (options.signal.aborted) onAbort();
    child.stdin.end(options.input);
  });
}

const excerpt = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 400 ? `${line.slice(0, 400)}...` : line;
};

async function state(project: Project): Promise<Pick<DescribeReport, "documents" | "decisions" | "openQuestions" | "checkErrors" | "advice">> {
  const [check, listed] = await Promise.all([checkProject(project), listDocuments(project)]);
  return {
    documents: listed.map((d) => ({ id: d.id, path: d.path, kind: d.kind ?? "", rules: d.rules.confirmed + d.rules.observed + d.rules.disputed })),
    decisions: check.counts.decisions,
    openQuestions: check.counts.open_questions,
    checkErrors: check.counts.errors,
    advice: check.advice.map((a) => a.message),
  };
}

/** Runs the documentation job in the project at or above `cwd`. */
export async function describeProject(cwd: string, options: DescribeOptions = {}): Promise<DescribeReport> {
  // `node --test` sets this in every test process. A test must bring its own environment, with its own `claude`:
  // the real one is never started, and nothing is sent to a model, under test.
  if (options.env === undefined && process.env["NODE_TEST_CONTEXT"] !== undefined && options.dryRun !== true) {
    throw new Error("a test must pass env to describeProject: the real Claude Code is never started under test");
  }
  const source = options.env ?? process.env;
  const setUp = findConfiguredRoot(cwd) !== null;
  let project = await loadProject(cwd);
  const model = options.model ?? project.model.name;
  const reach = await reachOf(project);
  const serverEnv: Record<string, string> = {};
  const registry = source[REGISTRY_ENV];
  if (registry !== undefined && registry !== "") serverEnv[REGISTRY_ENV] = registry;
  const input = { model, projectRoot: project.projectRoot, specRoot: project.specRoot, deny: reach.deny };
  const preview = describeArguments({ ...input, serverEnv: { ...serverEnv, [PARENT_LOCK_ENV]: "" } });
  const statement = statementOf(project, reach, model, setUp, ignoredBillingVariables(source));
  const base: DescribeReport = {
    ok: false, outcome: "failed", message: null, statement, invocation: ["claude", ...preview.shown], runId: null, model, turns: null, toolCalls: {}, refused: [], usage: null, account: null,
    documents: [], decisions: 0, openQuestions: 0, checkErrors: 0, advice: [], adopted: null,
  };
  if (options.dryRun) return { ...base, ok: true, outcome: "dry-run", message: "dry run: nothing was started and nothing was sent" };

  const path = outsidePath(source, project.projectRoot);
  const file = findClaude(path, project.projectRoot);
  if (file === null) return { ...base, outcome: "unavailable", message: "Claude Code is not installed: there is no `claude` on the PATH. See https://code.claude.com/docs/en/setup." };
  const temp = mkdtempSync(join(tmpdir(), "speckeeper-describe-"));
  try {
    if (isInside(project.projectRoot, temp)) return { ...base, outcome: "unavailable", message: "the temporary directory is inside the project; set TMPDIR to one outside it" };
    const noProfiles = join(temp, "anthropic");
    mkdirSync(noProfiles);
    const env = claudeEnvironment(source, path, noProfiles);
    // Attachments stay on: the agent's own Read is how it sees files. `@path` in the task is the playbook's, which has none.
    delete env["CLAUDE_CODE_DISABLE_ATTACHMENTS"];
    const login = await checkClaudeLogin(file, temp, env, options.signal);
    if (login !== null) return { ...base, outcome: "unavailable", message: login };

    if (options.yes === true) options.announce?.(statement);
    const approved = options.yes === true || (options.approve !== undefined && (await options.approve(statement)));
    if (!approved) return { ...base, outcome: "declined", message: options.approve === undefined ? "not started: approve what the agent may read with --yes, or run it where the question can be answered" : "not started: declined" };

    if (!setUp) {
      await initProject(cwd, {});
      project = await loadProject(cwd);
    }
    options.started?.(project.projectRoot);
    const started = options.now?.() ?? new Date();
    return await withRun(project, { command: "describe", args: [`--model=${model}`, ...(options.focus ? [`--focus=${options.focus}`] : [])], now: options.now }, async (run): Promise<DescribeReport> => {
      run.model("claude-code", model);
      run.step("Starting the agent");
      const { args } = describeArguments({ ...input, serverEnv: { ...serverEnv, [PARENT_LOCK_ENV]: run.lock.token } });
      const abort = new AbortController();
      const onOuter = (): void => abort.abort();
      options.signal?.addEventListener("abort", onOuter, { once: true });
      if (options.signal?.aborted) onOuter();
      const poll = setInterval(() => {
        if (run.cancelRequested) abort.abort();
      }, CANCEL_POLL_MS);
      const agent = (calls: Record<string, number>, turns: number | null, refused: string[], runs: string[]): RunAgent => ({ turns, toolCalls: { ...calls }, refused, runs });
      let end: AgentEnd;
      try {
        end = await runAgent(file, args, {
          cwd: project.projectRoot,
          env,
          input: describePrompt(project.specRoot, options.focus ?? ""),
          timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          signal: abort.signal,
          projectRoot: project.projectRoot,
          onCall: (name, subject, calls) => {
            const total = Object.values(calls).reduce((a, b) => a + b, 0);
            options.progress?.(`${name}${subject === "" ? "" : ` ${subject}`}`);
            // The record is for people watching, not a log: every tenth call is enough.
            if (total % 10 === 1 && !run.finished && !abort.signal.aborted) {
              run.step("The agent is working", { detail: `${total} tool call${total === 1 ? "" : "s"}; now ${name}${subject === "" ? "" : ` ${subject}`}` });
              run.agent(agent(calls, null, [], []));
            }
          },
        });
      } finally {
        clearInterval(poll);
        options.signal?.removeEventListener("abort", onOuter);
      }

      const result = end.result;
      const refused = (result?.permission_denials ?? []).map((d) => `${d.tool_name} ${subjectOf(d.tool_input).replace(`${project.projectRoot}/`, "")}`.trim());
      const usage: UsageReport | null =
        result === null
          ? null
          : {
              requests: 1,
              inputTokens: result.usage?.input_tokens,
              outputTokens: result.usage?.output_tokens,
              cacheReadTokens: result.usage?.cache_read_input_tokens,
              cacheWriteTokens: result.usage?.cache_creation_input_tokens,
              costUsd: result.total_cost_usd,
              // On a subscription: what the tokens would cost at list price, as Claude Code reports it.
              costBasis: "estimated",
            };
      if (usage) run.addUsage(usage);

      // What it left behind is reconciled whatever way it ended: files it edited must not stay unaccounted for.
      let adopted: AdoptReport | null = null;
      if (!end.serverFailed) {
        run.step("Adopting direct edits");
        adopted = await adoptEdits(project, {}, { acting: { via: "agent", tool: "describe.adopt", client: `claude-code ${model}` }, lock: run.lock, now: options.now });
      }
      const { runs } = await listRuns(project, { limit: 500 });
      const mine = runs.filter((r) => r.process.lock === run.lock.token && r.id !== run.id && r.startedAt >= started.toISOString()).reverse();
      run.agent(agent(end.toolCalls, result?.num_turns ?? null, refused, mine.map((r) => r.id)));
      for (const r of refused) run.notAnalyzed(r, "the agent was refused by the permission rules of this job");
      // An agent does not confirm a rule or settle a dispute (TRUST-02): an edit that would is not adopted, and a person is told.
      const unadopted = adopted !== null && adopted.refused.length > 0 ? `the agent's direct edits were not adopted: ${adopted.message}` : null;
      if (unadopted !== null) run.error(unadopted);
      const after = await state(project);
      run.documents(...after.documents.map((d) => ({ path: d.path, id: d.id, state: "written" as const, message: `${d.rules} rule${d.rules === 1 ? "" : "s"}` })));

      const report = { ...base, runId: run.id, turns: result?.num_turns ?? null, toolCalls: end.toolCalls, refused, usage, account: result?.result ?? null, adopted, ...after };
      if (end.serverFailed) {
        const message = "the agent could not reach SpecKeeper's MCP server, so it was stopped before it did anything";
        run.error(message);
        run.finish("failed", message);
        return { ...report, message };
      }
      if (end.stopped === "cancelled") {
        const message = ["stopped on request; what the agent had written by then is kept", ...(unadopted === null ? [] : [unadopted])].join(". ");
        run.finish("cancelled", message);
        return { ...report, outcome: "cancelled", message };
      }
      const failure =
        end.stopped === "timeout"
          ? `the agent did not finish within ${Math.round((options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 60000)} minutes; what it had written by then is kept`
          : result === null
            ? `Claude Code ended without a result${end.code === 0 ? "" : ` (exit code ${end.code})`}: ${excerpt(end.stderr) || "no message"}`
            : result.subtype === "error_max_turns"
              ? `the agent used all ${DESCRIBE_MAX_TURNS} turns without finishing; what it had written by then is kept`
              : result.is_error === true || result.subtype !== "success"
                ? `Claude Code failed: ${excerpt(result.result ?? "") || result.subtype || "no message"}`
                : null;
      if (failure !== null) {
        const message = [failure, ...(unadopted === null ? [] : [unadopted])].join(". ");
        run.error(failure);
        run.finish("failed", message);
        return { ...report, message };
      }
      const errors = after.checkErrors > 0 ? `${after.checkErrors} error${after.checkErrors === 1 ? "" : "s"} are left for \`speckeeper check\`` : null;
      if (errors !== null) run.error(errors);
      const open = errors === null && unadopted === null ? null : [errors, unadopted].filter((m) => m !== null).join(". ");
      run.finish(open === null ? "succeeded" : "failed", open);
      return { ...report, ok: open === null, outcome: "done", message: open };
    });
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

