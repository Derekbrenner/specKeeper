/**
 * Automatic sync (UI-09): while the server runs, look at each project's HEAD
 * on an interval and run `sync` when it has moved, as a run recorded with
 * trigger `automatic`. Opt-in per project and off by default.
 *
 * Where its settings live, and why. `<registry directory>/automatic-sync.json`,
 * beside the registry of tracked projects and keyed by the same project ID:
 * one file per person per machine, outside every repository. Turning it on is
 * consent to send code to a model without being asked each time, on this
 * person's account. project.toml is committed, so a switch there would turn it
 * on for everyone who clones the repository, on their accounts, without their
 * ever having seen what it means. `.speckeeper/local/` is not committed, but
 * it is emptied by `speckeeper purge` and travels with a copied folder; a
 * standing consent should do neither. A project that is no longer tracked
 * loses its settings.
 *
 * What it does and never does:
 * - It runs when HEAD (or the checked-out branch) differs from the one of its
 *   last attempt, not when HEAD differs from the last synced commit. A sync
 *   that could not analyze everything leaves the checkpoint where it was
 *   (GIT-07, GIT-08); looking at the checkpoint would start it again at every
 *   check. Its last attempt is kept in the settings file, so a restart does
 *   not repeat it either.
 * - It asks nobody before sending. That is what was agreed to when it was
 *   turned on, with the digest of exactly what was shown then (`disclosure`).
 *   When the exclusions, the redactions, the model or the provider change
 *   afterwards, the digest no longer matches and it stops until a person has
 *   read the new terms and turned it on again.
 * - The daily limit. Before a run sends, the spend of today's automatic runs
 *   (local time) is added up from their records. A billed cost and a
 *   list-price estimate count alike: under a subscription the limit is then a
 *   cap on work, not on money. A run whose cost is unknown counts as the part
 *   that is known, else as the estimate it showed before sending; when it has
 *   neither it counts as nothing and the figure is marked as a lower bound.
 *   The run does not send when the limit is reached, or when its own estimate
 *   would take the day past it: it is recorded as `paused` with the reason.
 *   It is tried again when HEAD moves, the day changes or the limit is raised.
 * - Another command holding the project's lock defers it to the next check,
 *   with no run recorded. One automatic run per project at a time.
 * - A branch that upkeep follows is upkeep's (src/upkeep): the same commits
 *   would be audited and paid for twice, and what sync wrote into the working
 *   tree would keep upkeep from moving it forward. On such a branch it starts
 *   nothing, remembers no attempt and says why. That holds while upkeep is
 *   paused too: whoever paused it did not ask for sync to take over.
 * - Runs of upkeep are recorded as automatic as well, and have a limit of
 *   their own: only automatic runs of `sync` are counted here.
 * - It never commits, stages or fetches: it is `syncCommits`, which does none.
 * - A project whose folder has gone is skipped, and looked for again next time.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { currentBranch, headCommit, openRepository, UNKNOWN_REVISION } from "../git/index.ts";
import { REPLAY_VARIABLE, openModel } from "../model/index.ts";
import type { SyncApprovalRequest } from "../pipeline/index.ts";
import { ConfigError, DEFAULT_EXCLUDE } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { listRuns } from "../runs/index.ts";
import type { SpecLocation } from "../documents/index.ts";
import { UpkeepStore } from "../upkeep/index.ts";
import { LockHeldError } from "../write/index.ts";
import { HttpError } from "./app.ts";
import { currentProject } from "./extras.ts";
import type { OpenProject, ProjectHost } from "./projects.ts";
import { REGISTRY_ENV } from "./registry.ts";
import { AUTOMATIC_OUTCOMES } from "./shared/model.ts";
import type { AutomaticDisclosure, AutomaticSync, AutomaticSyncRequest } from "./shared/model.ts";
import type { RunStarter } from "./start.ts";

export const AUTOMATIC_FILE = "automatic-sync.json";
/** How often HEAD is looked at, unless the server is told otherwise. */
export const DEFAULT_AUTOMATIC_INTERVAL_MS = 10_000;
/** Counts up when the sentences of `disclosure` change what is promised: every standing consent then has to be given again. */
const TERMS_VERSION = 1;

const AttemptSchema = z.object({
  at: z.string(),
  head: z.string(),
  branch: z.string().nullable(),
  outcome: z.enum(AUTOMATIC_OUTCOMES),
  runId: z.string().nullable(),
  reason: z.string().nullable(),
  /** The limit in force when it was paused by it, so that raising the limit tries again. */
  limitUsd: z.number().nullable(),
});
type Attempt = z.infer<typeof AttemptSchema>;

const SettingsSchema = z.object({
  enabled: z.boolean(),
  /** Paused by the person. */
  paused: z.boolean(),
  dailyLimitUsd: z.number().min(0),
  allowDirty: z.boolean(),
  /** The digest of the disclosure agreed to. */
  consent: z.string(),
  enabledAt: z.string(),
  lastAttempt: AttemptSchema.nullable(),
});
type Settings = z.infer<typeof SettingsSchema>;
const FileSchema = z.object({ schema: z.literal(1), projects: z.record(z.string(), SettingsSchema) });

export interface AutomaticOptions {
  /** Milliseconds between looks at HEAD. Null: no timer; `tick` is called by whoever has a clock of its own, as tests do. */
  readonly intervalMs: number | null;
  readonly now?: (() => Date) | undefined;
  readonly env: NodeJS.ProcessEnv | undefined;
}

export interface AutomaticController {
  readonly status: (opened: OpenProject) => Promise<AutomaticSync>;
  readonly disclosure: (opened: OpenProject, pendingCommits: number | null, git: boolean) => Promise<AutomaticDisclosure>;
  readonly change: (opened: OpenProject, request: AutomaticSyncRequest, git: boolean) => Promise<AutomaticSync>;
  /**
   * Looks at every project that has it on, once, and runs sync where HEAD has
   * moved. Resolves when the runs it started are over. Never rejects.
   */
  readonly tick: () => Promise<void>;
  /** Stops looking, for good. Runs under way are stopped by the run starter, which owns them; `idle` waits for them. */
  readonly close: () => void;
  /** Settles when no automatic run is in flight. */
  readonly idle: () => Promise<void>;
}

const usd = (n: number): string => `$${n.toFixed(2)}`;
const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * What today's automatic runs of a project spent, by the rules in this file's
 * header. `unknown`: at least one of them sent something and nothing says
 * what it cost, so `usd` is a lower bound.
 */
export async function automaticSpend(location: SpecLocation, now: Date): Promise<{ usd: number; unknown: boolean }> {
  let total = 0;
  let unknown = false;
  let before: string | undefined;
  for (;;) {
    const page = await listRuns(location, { command: "sync", trigger: "automatic", limit: 200, ...(before === undefined ? {} : { before }) });
    for (const run of page.runs) {
      const started = new Date(run.startedAt);
      // Newest first: the first run of an earlier day ends the count. A run stamped in the future is today's.
      if (!sameDay(started, now) && started.getTime() < now.getTime()) return { usd: total, unknown };
      const { usage, preview } = run;
      // Nothing was sent, or what was sent was a replayed recording: no request, no cost.
      if (usage === null) continue;
      if (usage.costUsd !== null) total += usage.costUsd;
      else if (usage.costAtLeastUsd !== null) {
        total += usage.costAtLeastUsd;
        unknown = true;
      } else if (usage.requests > 0 && preview?.estimatedCostUsd != null) total += preview.estimatedCostUsd;
      else if (usage.requests > 0) unknown = true;
    }
    if (page.next === null) return { usd: total, unknown };
    before = page.next;
  }
}

export function createAutomaticSync(host: ProjectHost, starter: Pick<RunStarter, "launchSync" | "atWork">, options: AutomaticOptions): AutomaticController {
  const file = join(dirname(host.registry.file), AUTOMATIC_FILE);
  const now = (): Date => options.now?.() ?? new Date();
  /** Projects with an automatic run in flight. */
  const flights = new Map<string, Promise<void>>();
  /** Per project, what the last look saw and why it did nothing, when that is worth saying. */
  const seen = new Map<string, { head: string | null; branch: string | null; deferred: string | null }>();
  let lastCheckAt: Date | null = null;
  let timer: NodeJS.Timeout | null = null;
  let closed = false;

  // --- The settings file ----------------------------------------------------------

  /** Every project's settings. A file that cannot be read turns nothing on. */
  const readAll = (): Record<string, Settings> => {
    try {
      return FileSchema.parse(JSON.parse(readFileSync(file, "utf8"))).projects;
    } catch {
      return {};
    }
  };
  const writeAll = (projects: Record<string, Settings>): void => {
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = join(dirname(file), `.${AUTOMATIC_FILE}.${process.pid}.${randomBytes(4).toString("hex")}`);
      writeFileSync(temporary, JSON.stringify({ schema: 1, projects }, null, 2) + "\n", { mode: 0o600 });
      renameSync(temporary, file);
    } catch (e) {
      throw new HttpError(409, "failed", `the automatic sync settings at ${file} cannot be written: ${(e as Error).message}`);
    }
  };
  const settingsOf = (id: string): Settings | null => readAll()[id] ?? null;
  const save = (id: string, settings: Settings | null): void => {
    const all = readAll();
    if (settings === null) delete all[id];
    else all[id] = settings;
    writeAll(all);
  };
  const saveAttempt = (id: string, attempt: Attempt): void => {
    const settings = settingsOf(id);
    // Turned off meanwhile: there is nothing to remember it for.
    if (settings === null) return;
    try {
      save(id, { ...settings, lastAttempt: attempt });
    } catch {
      // Not remembered: the worst that follows is one more attempt at the same commit.
    }
  };

  // --- What turning it on means -----------------------------------------------------

  const terms = (project: Project): { digest: string; provider: string; model: string; notices: string[]; exclude: string[] } => {
    const model = openModel(project, { env: options.env });
    const exclude = [...(project.configured ? project.exclude : DEFAULT_EXCLUDE)];
    const digest = createHash("sha256")
      .update(JSON.stringify({ v: TERMS_VERSION, root: project.projectRoot, specRoot: project.specRoot, provider: model.provider, model: model.model, exclude, redactEnv: project.redact.env, redactPatterns: project.redact.patterns }))
      .digest("hex")
      .slice(0, 32);
    return { digest, provider: model.provider, model: model.model, notices: [...model.notices], exclude };
  };

  const disclosure: AutomaticController["disclosure"] = async (opened, pendingCommits, git) => {
    const blank = { digest: "unavailable", provider: "unknown", model: "unknown", account: "", notices: [], sends: [], exclude: [], configured: false, redactEnv: [], redactPatterns: [], pendingCommits };
    let project: Project;
    let found: ReturnType<typeof terms>;
    try {
      project = await currentProject(opened.workspace.location);
      found = terms(project);
    } catch (e) {
      return { ...blank, blocked: `the project's settings cannot be used, so what would be sent cannot be said: ${e instanceof Error ? e.message : String(e)}` };
    }
    const replay = found.provider === "replay";
    return {
      digest: found.digest,
      provider: found.provider,
      model: found.model,
      account: replay
        ? `Nothing leaves this computer: ${REPLAY_VARIABLE} is set, so answers come from a recorded file and no model is asked.`
        : "Sent through Claude Code on this computer, under the Claude account it is logged in to. API keys in the environment are ignored, so the work counts against that subscription; the costs shown are list-price estimates of it, not charges.",
      notices: found.notices,
      sends: [
        "For each document whose paths cover a file changed between the last synced commit and HEAD: the diff of those files, and those files whole as they are at HEAD, as far as one request holds.",
        "With them: the text and examples of that document's rules, its title and its path globs, and the messages of up to 30 commits of the range.",
        "Committed content only. Nothing uncommitted in the working tree is read or sent.",
        "Never: spec files, files .gitignore matches, files the exclusions below match, binary files, and files that are not source code.",
      ],
      exclude: found.exclude,
      configured: project.configured,
      redactEnv: [...project.redact.env],
      redactPatterns: [...project.redact.patterns],
      pendingCommits,
      blocked: git ? null : "this folder is not a Git repository, and sync reads commits",
    };
  };

  // --- Status ---------------------------------------------------------------------

  const status: AutomaticController["status"] = async (opened) => {
    const id = opened.entry.id;
    const settings = settingsOf(id);
    const look = seen.get(id) ?? { head: null, branch: null, deferred: null };
    const at = now();
    const spend = await automaticSpend(opened.workspace.location, at).catch(() => ({ usd: 0, unknown: true }));
    const base = {
      head: look.head,
      branch: look.branch,
      spentTodayUsd: spend.usd,
      spendUnknown: spend.unknown,
      lastCheckAt: lastCheckAt?.toISOString() ?? null,
      intervalSeconds: options.intervalMs === null ? null : options.intervalMs / 1000,
    };
    if (settings === null || !settings.enabled) {
      return { ...base, enabled: false, state: "off", reason: null, pausedBy: null, dailyLimitUsd: settings?.dailyLimitUsd ?? null, allowDirty: settings?.allowDirty ?? false, lastAttempt: null, deferred: null, nextCheckAt: null };
    }
    const last = settings.lastAttempt;
    let state: AutomaticSync["state"] = "watching";
    let reason: string | null = null;
    let pausedBy: AutomaticSync["pausedBy"] = null;
    if (flights.has(id)) state = "running";
    else if (settings.paused) [state, reason, pausedBy] = ["paused", "paused here; it does not look at HEAD until it is resumed", "person"];
    else {
      let stale: string | null = null;
      try {
        if (terms(await currentProject(opened.workspace.location)).digest !== settings.consent) {
          stale = "the exclusions, redactions, model or provider of this project have changed since automatic sync was turned on, so what it would send is no longer what was agreed to; read it again and turn it on again";
        }
      } catch (e) {
        stale = `the project's settings cannot be used: ${e instanceof Error ? e.message : String(e)}`;
      }
      if (stale !== null) [state, reason, pausedBy] = ["paused", stale, "consent"];
      else if (last !== null && last.outcome === "paused" && !retryDue(settings, last, at)) [state, reason, pausedBy] = ["paused", last.reason ?? "the daily limit is reached", "limit"];
    }
    const looking = state !== "paused" && options.intervalMs !== null && !closed;
    return {
      ...base,
      enabled: true,
      state,
      reason,
      pausedBy,
      dailyLimitUsd: settings.dailyLimitUsd,
      allowDirty: settings.allowDirty,
      lastAttempt: last === null ? null : { at: last.at, head: last.head, outcome: last.outcome, runId: last.runId, reason: last.reason },
      deferred: state === "paused" ? null : look.deferred,
      nextCheckAt: looking ? new Date((lastCheckAt ?? at).getTime() + options.intervalMs!).toISOString() : null,
    };
  };

  const announce = async (opened: OpenProject): Promise<void> => {
    try {
      opened.send({ type: "automatic-sync", status: await status(opened) });
    } catch {
      // A page that is not told asks again by itself.
    }
  };

  // --- Looking, and running ---------------------------------------------------------

  /** A run paused by the limit is tried again on a new day, or when the limit has been changed. */
  const retryDue = (settings: Settings, last: Attempt, at: Date): boolean => !sameDay(new Date(last.at), at) || last.limitUsd !== settings.dailyLimitUsd;

  const decide = (id: string, location: SpecLocation) => async ({ preview }: SyncApprovalRequest): Promise<boolean | { pause: string }> => {
    // As they are now: it may have been paused or turned off while the run was reading the change.
    const settings = settingsOf(id);
    if (settings === null || !settings.enabled || settings.paused) return { pause: "automatic sync was paused or turned off before this run had sent anything" };
    const limit = settings.dailyLimitUsd;
    const spent = (await automaticSpend(location, now())).usd;
    if (spent >= limit) return { pause: `the daily limit of ${usd(limit)} for automatic sync is reached: ${usd(spent)} was spent by automatic runs today` };
    const estimate = preview.estimatedCostUsd;
    if (estimate !== null && spent + estimate > limit) {
      return { pause: `this change is estimated at ${usd(estimate)}, which on top of the ${usd(spent)} spent by automatic runs today would pass the daily limit of ${usd(limit)}` };
    }
    return true;
  };

  const run = async (opened: OpenProject, project: Project, settings: Settings, head: string, branch: string | null): Promise<void> => {
    const id = opened.entry.id;
    const look = seen.get(id)!;
    const attempt = (outcome: Attempt["outcome"], runId: string | null, reason: string | null): void =>
      saveAttempt(id, { at: now().toISOString(), head, branch, outcome, runId, reason, limitUsd: outcome === "paused" ? settings.dailyLimitUsd : null });
    const started = starter.launchSync(
      opened,
      project,
      { trigger: "automatic", allowDirty: settings.allowDirty, args: settings.allowDirty ? ["--allow-dirty"] : [], ...(options.now ? { now: options.now } : {}) },
      decide(id, opened.workspace.location),
    );
    try {
      await started.ready;
    } catch (e) {
      if (e instanceof LockHeldError) {
        // Someone else is writing. Nothing is recorded, and the next check tries again.
        look.deferred = `${e.message}; automatic sync tries again at its next check`;
        return;
      }
      attempt("failed", null, e instanceof Error ? e.message : String(e));
      return;
    }
    look.deferred = null;
    void announce(opened);
    const report = await started.report;
    // Stopped because the server is closing: not an attempt to remember, so the next server takes the commit up again.
    if (closed && (report === null || report.outcome === "cancelled")) return;
    if (report === null) attempt("failed", null, "the sync stopped with an error; its run in Activity says which");
    else attempt(report.outcome, report.runId, report.reason);
  };

  /** Why this branch is left to upkeep; null when upkeep does not follow it. */
  const leftToUpkeep = (location: SpecLocation, branch: string | null): string | null => {
    let settings;
    try {
      settings = new UpkeepStore(location, { ...(options.env ?? process.env), [REGISTRY_ENV]: dirname(host.registry.file) }).settings();
    } catch (e) {
      return `it cannot be told whether upkeep follows this branch, so automatic sync starts nothing: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (settings === null || settings.branch !== branch) return null;
    return `upkeep follows ${branch} on ${settings.remote} and audits its commits once they are there, so automatic sync leaves this branch to it${settings.paused ? "; upkeep is paused now" : ""}`;
  };

  const check = async (id: string): Promise<void> => {
    const settings = settingsOf(id);
    if (settings === null || !settings.enabled || settings.paused || flights.has(id)) return;
    let opened: OpenProject;
    try {
      // Fails for a folder that has gone. It is looked for again next time.
      opened = await host.open(id);
    } catch {
      return;
    }
    const look = seen.get(id) ?? { head: null, branch: null, deferred: null };
    seen.set(id, look);
    const before = JSON.stringify(look);
    const done = async (): Promise<void> => {
      if (JSON.stringify(look) !== before) await announce(opened);
    };
    const repository = await openRepository(opened.entry.path);
    const head = await headCommit(repository);
    if (repository === null || head === UNKNOWN_REVISION) return done();
    const branch = await currentBranch(repository);
    [look.head, look.branch] = [head, branch];
    const followed = leftToUpkeep(opened.workspace.location, branch);
    if (followed !== null) {
      look.deferred = followed;
      return done();
    }

    const last = settings.lastAttempt;
    const moved = last === null || last.head !== head || last.branch !== branch;
    const again = last !== null && last.outcome === "paused" && retryDue(settings, last, now());
    if (!moved && !again) {
      look.deferred = null;
      return done();
    }
    if (starter.atWork(id)) {
      look.deferred = "a run started here is at work in this project; automatic sync tries again at its next check";
      return done();
    }
    let project: Project;
    try {
      project = await currentProject(opened.workspace.location);
      // Not what was agreed to any more: `status` says so, and nothing is sent.
      if (terms(project).digest !== settings.consent) return done();
    } catch (e) {
      if (!(e instanceof ConfigError) && !(e instanceof Error)) throw e;
      return done();
    }
    // The server was closed while this look was under way: a closed server starts nothing.
    if (closed) return;
    const flight = run(opened, project, settings, head, branch).finally(() => {
      flights.delete(id);
      void announce(opened);
    });
    flights.set(id, flight);
    await flight;
  };

  const tick = async (): Promise<void> => {
    if (closed) return;
    lastCheckAt = now();
    let tracked: Set<string>;
    try {
      tracked = new Set(host.entries().map((p) => p.id));
    } catch {
      return;
    }
    const all = readAll();
    // A project that is no longer tracked has no settings to keep.
    const orphans = Object.keys(all).filter((id) => !tracked.has(id));
    if (orphans.length > 0) {
      try {
        writeAll(Object.fromEntries(Object.entries(all).filter(([id]) => tracked.has(id))));
      } catch {
        // Kept for now; nothing runs for them either way.
      }
    }
    await Promise.all(
      Object.keys(all)
        .filter((id) => tracked.has(id))
        .map((id) => check(id).catch(() => {})),
    );
  };

  const soon = (): void => {
    if (options.intervalMs === null || closed) return;
    setTimeout(() => void tick(), 0).unref();
  };

  if (options.intervalMs !== null) {
    timer = setInterval(() => void tick(), options.intervalMs);
    timer.unref();
  }

  const change: AutomaticController["change"] = async (opened, request, git) => {
    const id = opened.entry.id;
    const current = settingsOf(id);
    if (request.action === "enable") {
      const shown = await disclosure(opened, null, git);
      if (shown.blocked !== null) throw new HttpError(409, "failed", `automatic sync cannot be turned on: ${shown.blocked}`);
      // Turning it on is agreeing to what was shown. Something else was shown than is true now: nothing is turned on.
      if (request.consent !== shown.digest) {
        throw new HttpError(409, "failed", "what automatic sync would send has changed since this page showed it; read it again, then turn it on");
      }
      save(id, { enabled: true, paused: false, dailyLimitUsd: request.dailyLimitUsd, allowDirty: request.allowDirty === true, consent: shown.digest, enabledAt: now().toISOString(), lastAttempt: null });
      soon();
    } else if (request.action === "disable") {
      // Forgotten whole: turning it on again is agreeing again.
      save(id, null);
      seen.delete(id);
    } else {
      if (current === null || !current.enabled) throw new HttpError(409, "failed", "automatic sync is off for this project; turn it on first");
      if (request.action === "pause") save(id, { ...current, paused: true });
      else if (request.action === "resume") {
        save(id, { ...current, paused: false });
        soon();
      } else {
        save(id, { ...current, dailyLimitUsd: request.dailyLimitUsd });
        soon();
      }
    }
    const next = await status(opened);
    opened.send({ type: "automatic-sync", status: next });
    return next;
  };

  return {
    status,
    disclosure,
    change,
    tick,
    close: () => {
      closed = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
    idle: async () => {
      await Promise.all([...flights.values()].map((f) => f.catch(() => {})));
    },
  };
}
