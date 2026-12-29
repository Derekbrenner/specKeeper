/**
 * What the server and the browser agree on about upkeep (UPKEEP-09): its
 * routes, its state, the terms of turning it on, and the changes a person can
 * ask for. Browser-safe: imports nothing but Zod.
 */
import { z } from "zod";

/** Routes of one project, addressed like those of `API` (api.ts). */
export const UPKEEP_API = {
  /** GET: where upkeep of this project stands. Reads only; fetches nothing. POST UpkeepRequest: turn it on or off, pause it, resume it, change its limit, or run it now. */
  upkeep: "/api/upkeep",
  /** GET ?branch=&remote=: what turning it on for that branch means. Asks the remote whether the branch is there. */
  terms: "/api/upkeep/terms",
} as const;

export const MIN_UPKEEP_LIMIT_USD = 0.01;
export const MAX_UPKEEP_LIMIT_USD = 10_000;

export const UPKEEP_STEPS = ["fetch", "audit", "recheck", "renew", "push", "fast-forward"] as const;

/**
 * - `off`
 * - `waiting`: nothing was due when the branch was last fetched. Not the same as up to date.
 * - `running`: this server is at it.
 * - `due`: something is left to do, or the last run did not finish.
 * - `limit`: held by the daily limit. `paused`: by the person. What is due stays due in both.
 * - `unreadable`: its settings cannot be read, so nothing runs; turning it off gets past that.
 */
export const UPKEEP_STATES = ["off", "waiting", "running", "due", "paused", "limit", "unreadable"] as const;

const NameSchema = z.string().min(1).max(255);

export const UpkeepStatusSchema = z.object({
  state: z.enum(UPKEEP_STATES),
  /** What the run under way is doing; null when none is, or it has just begun. */
  step: z.enum(UPKEEP_STEPS).nullable(),
  /** Paused while a run is under way: it finishes the request it has sent, and sends and pushes nothing more. */
  pausing: z.boolean(),
  /** Why it cannot be turned on here; null when it can, or is on. */
  blocked: z.string().nullable(),
  /** The project's remotes while it is off, with the branches seen there and the one to offer first. */
  remotes: z.array(z.object({ name: z.string(), branches: z.array(z.string()), suggested: z.string().nullable() })),
  remote: z.string().nullable(),
  branch: z.string().nullable(),
  /** Everything up to this commit has been audited. */
  audited: z.string().nullable(),
  auditedAt: z.string().nullable(),
  /** The newest commit of the branch when it was last fetched; there may be newer ones. */
  tip: z.string().nullable(),
  due: z.object({ commits: z.number().int().min(0), renewal: z.boolean(), rechecks: z.boolean() }),
  /** Why something is still due, or why nothing runs. */
  reason: z.string().nullable(),
  dailyLimitUsd: z.number().nullable(),
  /** By upkeep alone; automatic sync's runs are counted against a limit of their own. */
  spentTodayUsd: z.number(),
  /** Some request did not say what it cost; its estimate is in `spentTodayUsd`. */
  spendUnknown: z.boolean(),
  lastAttempt: z.object({ at: z.string(), outcome: z.string(), reason: z.string().nullable(), runId: z.string().nullable(), commit: z.string().nullable() }).nullable(),
  /** The developer's copy of the branch, when it was left behind, and what to run to catch up. */
  localBehind: z.object({ reason: z.string(), suggest: z.string() }).nullable(),
  /** When this server looks at the branch next by itself; null when it does not. */
  nextCheckAt: z.string().nullable(),
  /** Null: this server has no timer. */
  intervalSeconds: z.number().nullable(),
});
export type UpkeepStatus = z.infer<typeof UpkeepStatusSchema>;

export const UpkeepTermsSchema = z.object({
  /** Names all of this but the limit. Agreeing is giving it back. */
  digest: z.string(),
  remote: z.string(),
  branch: z.string(),
  pushesTo: z.string(),
  start: z.string(),
  sends: z.string(),
  commits: z.string(),
  pushes: z.string(),
  spends: z.string(),
  runs: z.string(),
  exclude: z.array(z.string()),
  dailyLimitUsd: z.number(),
});
export type UpkeepTerms = z.infer<typeof UpkeepTermsSchema>;

const LimitSchema = z.number().min(MIN_UPKEEP_LIMIT_USD).max(MAX_UPKEEP_LIMIT_USD);
/** `POST UPKEEP_API.upkeep`. Turning it on carries the digest of the terms the person read. */
export const UpkeepRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enable"), branch: NameSchema, remote: NameSchema, dailyLimitUsd: LimitSchema, consent: z.string().min(1).max(200) }),
  z.object({ action: z.literal("disable") }),
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("resume") }),
  z.object({ action: z.literal("limit"), dailyLimitUsd: LimitSchema }),
  z.object({ action: z.literal("run") }),
]);
export type UpkeepRequest = z.infer<typeof UpkeepRequestSchema>;
export const UpkeepChangeSchema = z.object({ ok: z.literal(true), status: UpkeepStatusSchema });
