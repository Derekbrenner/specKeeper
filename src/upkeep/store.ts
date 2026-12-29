/**
 * What upkeep keeps about a project, per person and machine, outside every
 * repository: `<registry directory>/upkeep/<key>/`, beside the settings of
 * automatic sync and for the same reasons. Turning upkeep on is one person's
 * consent to send code and to push with their sign-in, so it must not travel
 * with a clone, as project.toml would, nor be emptied by `speckeeper purge`,
 * as `.speckeeper/local/` is.
 *
 * - `settings.json`: what the person chose. Written only by turning upkeep on
 *   or off, pausing or resuming it, and changing its daily limit.
 * - `state.json`: what the runs found, written only by a run. It belongs to
 *   one turning-on, by its ID, so nothing of an earlier one is taken over.
 *   The audited commit in it is upkeep's own; the last synced commit of
 *   `speckeeper sync` is neither read nor moved.
 * - `worktree.json`: the temporary worktree of the run under way. One that is
 *   there without a run was left by a killed one (see worktree.ts).
 *
 * The key is a digest of the project's folder, so an untracked project can
 * have upkeep too, and a copied or moved folder has to be asked for again.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { SpecLocation } from "../documents/index.ts";
import { withoutCredentials } from "../git/upkeep.ts";
import { realPath } from "../projects/index.ts";
import { registryDir } from "../server/registry.ts";
import { acquireLock } from "../write/index.ts";
import type { ProjectLock } from "../write/index.ts";
import { DEFAULT_DAILY_LIMIT_USD } from "./spend.ts";

const CommitSchema = z.string().regex(/^[0-9a-f]{40,64}$/);

const SettingsSchema = z.object({
  schema: z.literal(1),
  /** New each time upkeep is turned on. */
  id: z.string(),
  projectRoot: z.string(),
  remote: z.string(),
  /** Digest of the remote's address, so that another address under the same name needs a new consent. */
  address: z.string(),
  branch: z.string(),
  enabledAt: z.string(),
  /** Settings written before there was a limit get the default: less than was agreed to, never more. */
  dailyLimitUsd: z.number().min(0).default(DEFAULT_DAILY_LIMIT_USD),
  /** Paused by the person. */
  paused: z.boolean().default(false),
});
export type UpkeepSettings = z.infer<typeof SettingsSchema>;

/**
 * - `off`: upkeep is not on for this project. Nothing ran.
 * - `busy`: another upkeep of this project is at work.
 * - `nothing-due`: no commit since the last audit changed code. Nothing was sent.
 * - `pushed`: audited, and one commit with the changes was pushed.
 * - `verified`: audited, and the spec already said what the code does.
 * - `unchanged`: audited and nothing had to change, but some of the range could not be looked at; the report lists it.
 * - `paused`: a spend limit, or the person paused it. `cancelled`: stopped on request.
 * - `not-analyzed`: the model gave no usable answer, or a document had to be left out.
 * - `refused`: the remote did not take the push.
 * - `gap`: the audited commit is no longer part of the branch, as after a force-push.
 * - `failed`: anything else, such as no network.
 * From `paused` on the commits stay due.
 */
export const UPKEEP_OUTCOMES = ["off", "busy", "nothing-due", "pushed", "verified", "unchanged", "paused", "cancelled", "not-analyzed", "refused", "gap", "failed"] as const;
export type UpkeepOutcome = (typeof UPKEEP_OUTCOMES)[number];

/** A finished audit that is not on the branch yet, so that the next run need not pay for it again. */
const PendingSchema = z.object({
  /** The commit, held under a ref of upkeep's own, and the commit of the branch it was made on. */
  commit: CommitSchema,
  base: CommitSchema,
  /** The files it changes, relative to the project root. */
  files: z.array(z.string()),
  runs: z.array(z.string()),
  disputes: z.array(z.string()),
  renewalDue: z.boolean(),
  rechecksDue: z.boolean().default(false),
});
export type PendingAudit = z.infer<typeof PendingSchema>;

export const PAUSED_BY = ["person", "daily-limit", "run-limit"] as const;
export type PausedBy = (typeof PAUSED_BY)[number];

const LocalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("current") }),
  z.object({ kind: z.literal("moved"), from: z.string(), to: z.string() }),
  z.object({ kind: z.literal("left"), reason: z.string(), suggest: z.string() }),
]);

const StateSchema = z.object({
  schema: z.literal(1),
  settings: z.string(),
  /** Everything of the branch up to here has been audited. Never moves when a run could not finish. */
  audited: CommitSchema,
  auditedAt: z.string(),
  /** The newest commit of the branch when it was last fetched. */
  tip: CommitSchema,
  /** The audit was finished and pushed, and renewing stale citations was not (RENEW-07). */
  renewalDue: z.boolean(),
  /**
   * Pairs of a rule and a test that changed up to here have been rechecked
   * (CHECK-06). Behind `audited` while some are still to do, and after
   * commits that changed only specs, which are passed over without a run: the
   * next recheck looks at what changed since. Absent in older files, which
   * begin at `audited`.
   */
  rechecked: CommitSchema.optional(),
  /** Some of them could not be rechecked, so there is something to do without a new commit. */
  rechecksDue: z.boolean().default(false),
  pending: PendingSchema.nullable(),
  lastAttempt: z
    .object({
      at: z.string(),
      outcome: z.enum(UPKEEP_OUTCOMES),
      reason: z.string().nullable(),
      runs: z.array(z.string()),
      /** The commit pushed; null when none was. */
      commit: CommitSchema.nullable(),
      local: LocalSchema.nullable(),
      /** What stopped it from sending, when something did: the person, the daily limit, or the limit its caller gave it. */
      pausedBy: z.enum(PAUSED_BY).nullable().default(null),
      /** The daily limit then, so that changing it tries again. */
      limitUsd: z.number().nullable().default(null),
      /** Why renewals or rechecks stay due after a run that otherwise did its work. */
      left: z.string().nullable().default(null),
    })
    .nullable(),
});
export type UpkeepState = z.infer<typeof StateSchema> & { readonly rechecked: string };

const WorktreeSchema = z.object({ path: z.string() });

export const addressDigest = (address: { readonly fetch: string; readonly push: string }): string =>
  createHash("sha256").update(`${withoutCredentials(address.fetch)}\n${withoutCredentials(address.push)}`).digest("hex");

export class UpkeepStore {
  readonly key: string;
  readonly dir: string;

  constructor(location: SpecLocation, env: NodeJS.ProcessEnv = process.env) {
    this.key = createHash("sha256").update(realPath(location.projectRoot)).digest("hex").slice(0, 16);
    this.dir = join(registryDir(env), "upkeep", this.key);
  }

  /** Refs of upkeep's own in the project's repository: neither branches nor tags. */
  get refs(): { readonly tip: string; readonly pending: string } {
    return { tip: `refs/speckeeper/upkeep/${this.key}/tip`, pending: `refs/speckeeper/upkeep/${this.key}/pending` };
  }

  #read<T>(name: string, schema: z.ZodType<T>): T | null {
    let text: string;
    const file = join(this.dir, name);
    try {
      text = readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    try {
      return schema.parse(JSON.parse(text));
    } catch {
      throw new Error(`${file} cannot be read; turn upkeep off and on again`);
    }
  }

  #write(name: string, value: unknown): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = join(this.dir, `.${name}.${process.pid}.${randomBytes(4).toString("hex")}`);
    writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, join(this.dir, name));
  }

  /** Null when upkeep is off. */
  settings(): UpkeepSettings | null {
    return this.#read("settings.json", SettingsSchema);
  }

  state(settings: UpkeepSettings): UpkeepState {
    const state = this.#read("state.json", StateSchema);
    if (state === null || state.settings !== settings.id) throw new Error("upkeep does not know what it has audited; turn it off and on again");
    return { ...state, rechecked: state.rechecked ?? state.audited };
  }

  /** The state goes first: settings without it would be upkeep that knows no beginning. */
  turnOn(settings: UpkeepSettings, state: UpkeepState): void {
    this.#write("state.json", state);
    this.#write("settings.json", settings);
  }

  /** Changes the limit or the pause of upkeep that is on, and nothing of what was audited. */
  change(changes: Partial<Pick<UpkeepSettings, "dailyLimitUsd" | "paused">>): UpkeepSettings {
    const settings = this.settings();
    if (settings === null) throw new Error("upkeep is off for this project; turn it on first");
    const next = { ...settings, ...changes };
    this.#write("settings.json", next);
    return next;
  }

  /** Whether this turning-on still stands: a person may have turned upkeep off, or to another branch, during a run. */
  stands(settings: UpkeepSettings): boolean {
    try {
      return this.settings()?.id === settings.id;
    } catch {
      return false;
    }
  }

  saveState(settings: UpkeepSettings, state: UpkeepState): void {
    if (this.stands(settings)) this.#write("state.json", state);
  }

  turnOff(): void {
    for (const name of ["settings.json", "state.json"]) rmSync(join(this.dir, name), { force: true });
    try {
      rmdirSync(this.dir);
    } catch {
      // A run is still at work there.
    }
  }

  worktree(): string | null {
    return this.#read("worktree.json", WorktreeSchema)?.path ?? null;
  }

  noteWorktree(path: string | null): void {
    if (path === null) rmSync(join(this.dir, "worktree.json"), { force: true });
    else this.#write("worktree.json", { path });
  }

  /**
   * One upkeep per project at a time. This is not the project's lock, which a
   * run takes only in its own worktree: commands in the developer's checkout
   * never wait for an audit. Throws `LockHeldError`.
   */
  lock(): ProjectLock {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    return acquireLock({ projectRoot: this.dir, specRoot: "specs" }, "upkeep");
  }
}
