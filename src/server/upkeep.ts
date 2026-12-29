/**
 * Upkeep while the workspace runs (UPKEEP-01, UPKEEP-09): start `runUpkeep`
 * for each tracked project that has it on, shortly after the server started
 * and then every few minutes, and show and change it from the page.
 *
 * What a run does, spends and refuses is decided in src/upkeep, the same for
 * the command, a scheduler and this server. This file only decides when:
 *
 * - Never for a project where it is off or paused, nor while the daily limit
 *   would stop the run again: until the next day or a changed limit.
 * - One run per project at a time. Where the command is at work, the lock says
 *   so and the next look tries again.
 * - After a run that failed or left something due it waits twice as long each
 *   time, up to four hours, so that a branch that refuses the push or a remote
 *   that is away is not asked over and over. A run that did its work, and
 *   anything a person does here, starts from the beginning.
 * - When the server closes, a run under way is aborted: it sends and pushes
 *   nothing more and removes its worktree, and `idle` waits for that. Its
 *   commits stay due for the next start.
 *
 * Its settings are read beside the registry this server uses, whatever the
 * environment says, so a server with a registry of its own acts on nothing
 * that belongs to another.
 */
import { dirname } from "node:path";
import type { FastifyInstance } from "fastify";
import { currentBranch, openRepository, runGit } from "../git/index.ts";
import type { GitRepository } from "../git/index.ts";
import { remoteNames, withoutCredentials } from "../git/upkeep.ts";
import { changeUpkeep, describeUpkeep, runUpkeep, turnOffUpkeep, turnOnUpkeep, upkeepStatus, upkeepWanted } from "../upkeep/index.ts";
import type { UpkeepReport, UpkeepStep } from "../upkeep/index.ts";
import { HttpError, mutation, read, scoped } from "./app.ts";
import { currentProject } from "./extras.ts";
import type { OpenProject, ProjectHost } from "./projects.ts";
import { REGISTRY_ENV } from "./registry.ts";
import { UPKEEP_API, UpkeepChangeSchema, UpkeepRequestSchema, UpkeepStatusSchema, UpkeepTermsSchema } from "./shared/upkeep.ts";
import type { UpkeepRequest, UpkeepStatus, UpkeepTerms } from "./shared/upkeep.ts";

export const DEFAULT_UPKEEP_INTERVAL_MS = 5 * 60_000;
/** After the server started, so that opening the workspace is not slowed by a fetch. */
export const FIRST_UPKEEP_MS = 5_000;
/** The longest wait after runs that keep failing. */
export const MAX_UPKEEP_WAIT_MS = 4 * 60 * 60_000;

export interface UpkeepControllerOptions {
  /** Milliseconds between looks. Null: no timer; `tick` is called by whoever has a clock of its own, as tests do. */
  readonly intervalMs: number | null;
  readonly now?: (() => Date) | undefined;
  readonly env: NodeJS.ProcessEnv | undefined;
}

export interface UpkeepController {
  readonly status: (opened: OpenProject) => Promise<UpkeepStatus>;
  /** What turning it on for a branch means. Fails when it cannot be turned on. */
  readonly terms: (opened: OpenProject, branch: string, remote?: string) => Promise<UpkeepTerms>;
  readonly change: (opened: OpenProject, request: UpkeepRequest) => Promise<UpkeepStatus>;
  /** Looks at every tracked project once and runs upkeep where it is wanted. Resolves when those runs are over. Never rejects. */
  readonly tick: () => Promise<void>;
  /** Stops looking, for good, and aborts the runs under way. */
  readonly close: () => void;
  /** Settles when no run of this server is in flight. */
  readonly idle: () => Promise<void>;
}

interface Flight {
  readonly abort: AbortController;
  readonly done: Promise<void>;
  step: UpkeepStep | null;
}

const messageOf = (e: unknown): string => withoutCredentials(e instanceof Error ? e.message : String(e));
const refuse = (e: unknown): never => {
  throw e instanceof HttpError ? e : new HttpError(409, "failed", messageOf(e));
};

/** The branches of each remote as they were last fetched, and the one to offer first: the remote's own default, then the one checked out. */
async function remoteBranches(repo: GitRepository): Promise<UpkeepStatus["remotes"]> {
  const [names, refs, current] = await Promise.all([remoteNames(repo), runGit(repo.root, ["for-each-ref", "--format=%(refname)%00%(symref)", "refs/remotes"]), currentBranch(repo)]);
  const lines = refs === null || refs.code !== 0 ? [] : refs.stdout.split("\n").filter((l) => l !== "").map((l) => l.split("\0") as [string, string]);
  return names.map((name) => {
    const prefix = `refs/remotes/${name}/`;
    const branches = lines.filter(([ref, target]) => target === "" && ref.startsWith(prefix)).map(([ref]) => ref.slice(prefix.length));
    const head = lines.find(([ref]) => ref === `${prefix}HEAD`)?.[1] ?? "";
    const offered = [head.slice(prefix.length), "main", "master", current ?? ""].find((b) => b !== "" && branches.includes(b));
    return { name, branches, suggested: offered ?? current };
  });
}

/** Create it after the run starter, whose reason not to remove a project it adds to. */
export function createUpkeep(host: ProjectHost, options: UpkeepControllerOptions): UpkeepController {
  const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env), [REGISTRY_ENV]: dirname(host.registry.file) };
  const now = (): Date => options.now?.() ?? new Date();
  const common = { env, now };
  const interval = options.intervalMs ?? DEFAULT_UPKEEP_INTERVAL_MS;
  const flights = new Map<string, Flight>();
  /** Per project, how many runs in a row left something undone, and when the next may start. */
  const waits = new Map<string, { readonly failures: number; readonly until: number }>();
  /** Why a run could not even begin, where no state of upkeep's own could say it. */
  const problems = new Map<string, string>();
  let lastLook: number | null = null;
  let closed = false;

  const started = host.busy;
  host.busy = (id) => started(id) ?? (flights.has(id) ? "upkeep is at work in this project; turn it off or wait for it to end, then remove the project" : null);

  // --- Running --------------------------------------------------------------------

  const wait = (id: string): void => {
    const failures = (waits.get(id)?.failures ?? 0) + 1;
    waits.set(id, { failures, until: now().getTime() + Math.min(interval * 2 ** failures, MAX_UPKEEP_WAIT_MS) });
  };

  const learn = (id: string, report: UpkeepReport): void => {
    // Another process is at it: that says nothing about how it goes.
    if (report.outcome === "busy" || report.outcome === "cancelled") return;
    // A pause and the daily limit hold by themselves (`upkeepWanted`), and end by themselves.
    if (report.ok ? !report.due.renewal && !report.due.rechecks : report.outcome === "paused") waits.delete(id);
    else wait(id);
  };

  const start = (opened: OpenProject): Flight => {
    const { id } = opened.entry;
    const abort = new AbortController();
    const work = async (): Promise<void> => {
      try {
        const project = await currentProject(opened.workspace.location);
        const report = await runUpkeep(project, { ...common, signal: abort.signal, progress: ({ step }) => void (flight.step = step) });
        problems.delete(id);
        learn(id, report);
      } catch (e) {
        problems.set(id, messageOf(e));
        wait(id);
      } finally {
        flights.delete(id);
        // It may have moved the checkout forward, and brought run records home.
        opened.workspace.refresh();
      }
    };
    // Begins after `flights` knows of it.
    const flight: Flight = { abort, step: null, done: Promise.resolve().then(work) };
    flights.set(id, flight);
    return flight;
  };

  const wanted = (path: string): boolean => {
    try {
      return upkeepWanted({ projectRoot: path, specRoot: "" }, common);
    } catch {
      // Unreadable: `status` says so.
      return false;
    }
  };

  const look = async (id: string, path: string): Promise<void> => {
    if (flights.has(id) || (waits.get(id)?.until ?? 0) > now().getTime() || !wanted(path)) return;
    // Fails for a folder that has gone. It is looked for again next time.
    const opened = await host.open(id);
    if (closed || flights.has(id)) return;
    await start(opened).done;
  };

  const tick = async (): Promise<void> => {
    if (closed) return;
    lastLook = now().getTime();
    try {
      await Promise.all(host.entries().map((p) => look(p.id, p.path).catch(() => {})));
    } catch {
      // The registry cannot be read; the project list says so.
    }
  };

  const createdAt = now().getTime();
  let first: NodeJS.Timeout | null = null;
  let timer: NodeJS.Timeout | null = null;
  if (options.intervalMs !== null) {
    first = setTimeout(() => void tick(), FIRST_UPKEEP_MS);
    timer = setInterval(() => void tick(), options.intervalMs);
    first.unref();
    timer.unref();
  }

  /** Whoever changes something here wants it to go on now, not after a wait that was for a run nobody watched. */
  const soon = (opened: OpenProject): void => {
    waits.delete(opened.entry.id);
    if (options.intervalMs !== null && !closed) void look(opened.entry.id, opened.entry.path).catch(() => {});
  };

  const stop = async (id: string): Promise<void> => {
    const flight = flights.get(id);
    flight?.abort.abort();
    await flight?.done;
  };

  // --- Status ---------------------------------------------------------------------

  const status: UpkeepController["status"] = async (opened) => {
    const { id, path } = opened.entry;
    const flight = flights.get(id);
    const location = opened.workspace.location;
    const base = {
      step: flight?.step ?? null, pausing: false, blocked: null, remotes: [], remote: null, branch: null, audited: null, auditedAt: null, tip: null, due: { commits: 0, renewal: false, rechecks: false }, reason: null,
      dailyLimitUsd: null, spentTodayUsd: 0, spendUnknown: false, lastAttempt: null, localBehind: null, nextCheckAt: null, intervalSeconds: options.intervalMs === null ? null : options.intervalMs / 1000,
    };
    let found;
    try {
      found = await upkeepStatus(location, common);
    } catch (e) {
      return { ...base, state: "unreadable", reason: messageOf(e) };
    }
    if (!found.enabled || found.standing === "off") {
      const repo = await openRepository(path);
      if (repo === null) return { ...base, state: "off", blocked: "upkeep follows a branch of a Git remote, and this folder is not in a Git repository" };
      const remotes = await remoteBranches(repo);
      const configured = await currentProject(location).then((p) => p.configured, () => false);
      const blocked =
        remotes.length === 0 ? "upkeep follows a branch of a Git remote, and this project has no remote; add one with `git remote add origin <address>`"
        : configured ? null : "this project has no usable .speckeeper/project.toml yet; set it up and push it first";
      return { ...base, state: "off", blocked, remotes };
    }
    const held = found.standing === "paused" || found.standing === "limit";
    let nextCheckAt: string | null = null;
    if (options.intervalMs !== null && !closed && !held && flight === undefined) {
      // The first look at or after the end of the wait, which is when the timer finds it over.
      let next = lastLook === null ? createdAt + FIRST_UPKEEP_MS : lastLook + interval;
      const until = waits.get(id)?.until ?? 0;
      if (until > next) next += Math.ceil((until - next) / interval) * interval;
      nextCheckAt = new Date(next).toISOString();
    }
    const last = found.lastAttempt;
    const problem = problems.get(id) ?? null;
    return {
      ...base,
      state: flight !== undefined ? "running" : problem !== null && found.standing === "waiting" ? "due" : found.standing,
      pausing: flight !== undefined && found.standing === "paused",
      remote: found.remote,
      branch: found.branch,
      audited: found.audited,
      auditedAt: found.auditedAt,
      tip: found.tip,
      due: found.due,
      reason: held ? found.reason : (problem ?? found.reason),
      dailyLimitUsd: found.dailyLimitUsd,
      spentTodayUsd: found.spentToday.usd,
      spendUnknown: found.spentToday.unknown,
      lastAttempt: last === null ? null : { at: last.at, outcome: last.outcome, reason: last.reason, runId: last.runs.at(-1) ?? null, commit: last.commit },
      localBehind: found.localBehind === null ? null : { reason: found.localBehind.reason, suggest: found.localBehind.suggest },
      nextCheckAt,
    };
  };

  // --- Changing it ------------------------------------------------------------------

  const describe = async (opened: OpenProject, branch: string, remote: string | undefined, dailyLimitUsd?: number) => {
    const project = await currentProject(opened.workspace.location);
    return { project, shown: await describeUpkeep(project, branch, { remote, dailyLimitUsd, env }) };
  };

  const terms: UpkeepController["terms"] = async (opened, branch, remote) => {
    const { shown } = await describe(opened, branch, remote).catch(refuse);
    return { ...shown, exclude: [...shown.exclude] };
  };

  const change: UpkeepController["change"] = async (opened, request) => {
    const { id } = opened.entry;
    try {
      if (request.action === "enable") {
        const { project, shown } = await describe(opened, request.branch, request.remote, request.dailyLimitUsd);
        // Agreeing is to what was read. Something else is true now: nothing is turned on.
        if (request.consent !== shown.digest) throw new HttpError(409, "failed", `what upkeep would do has changed since this page showed it, or a commit has reached ${request.branch}; read it again, then turn it on`);
        await stop(id);
        await turnOnUpkeep(project, shown, common);
        problems.delete(id);
        soon(opened);
      } else if (request.action === "disable") {
        // Whatever is under way ends first, so that turning it off can also tidy up.
        await stop(id);
        await turnOffUpkeep(opened.workspace.location, common);
        problems.delete(id);
        waits.delete(id);
      } else if (request.action === "run") {
        const { state } = await status(opened);
        if (state === "off" || state === "unreadable") throw new HttpError(409, "failed", "upkeep is off for this project; turn it on first");
        if (state === "paused") throw new HttpError(409, "failed", "upkeep is paused; resume it first");
        if (closed) throw new HttpError(409, "failed", "the workspace is closing");
        waits.delete(id);
        if (!flights.has(id)) start(opened);
      } else {
        // A run under way sees a pause and a new limit before its next request and before its push.
        changeUpkeep(opened.workspace.location, request.action === "limit" ? { dailyLimitUsd: request.dailyLimitUsd } : { paused: request.action === "pause" }, common);
        if (request.action !== "pause") soon(opened);
      }
    } catch (e) {
      refuse(e);
    }
    return status(opened);
  };

  return {
    status,
    terms,
    change,
    tick,
    close: () => {
      closed = true;
      if (first !== null) clearTimeout(first);
      if (timer !== null) clearInterval(timer);
      for (const flight of flights.values()) flight.abort.abort();
    },
    idle: async () => {
      await Promise.all([...flights.values()].map((f) => f.done));
    },
  };
}

export function registerUpkeep(app: FastifyInstance, host: ProjectHost, upkeep: UpkeepController): void {
  read(app, scoped(UPKEEP_API.upkeep), UpkeepStatusSchema, async (request) => upkeep.status(await host.of(request)));

  read(app, scoped(UPKEEP_API.terms), UpkeepTermsSchema, async (request) => {
    const opened = await host.of(request);
    const { branch, remote } = request.query as { branch?: unknown; remote?: unknown };
    if (typeof branch !== "string" || branch === "" || (remote !== undefined && typeof remote !== "string")) throw new HttpError(400, "invalid-request", "branch is required");
    return upkeep.terms(opened, branch, remote);
  });

  mutation(app, scoped(UPKEEP_API.upkeep), { body: UpkeepRequestSchema, response: UpkeepChangeSchema }, async (body, request) => ({ ok: true as const, status: await upkeep.change(await host.of(request), body) }));
}
