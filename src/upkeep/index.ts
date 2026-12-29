/**
 * Upkeep: the spec follows a branch of the Git remote without being asked
 * (specs/keeper/upkeep.md). A person turns it on for one branch; from then
 * on `runUpkeep`, started by a person, a scheduler or the workspace, audits
 * what reached that branch and pushes the spec updates to it.
 *
 * - `describeUpkeep` says what turning it on means, `turnOnUpkeep` does it
 *   for exactly what was described, `turnOffUpkeep` ends it.
 * - `changeUpkeep` pauses it, resumes it and changes its daily limit, and
 *   forgets nothing of what was audited.
 * - `runUpkeep` does the audit that is due. It takes an abort signal from its
 *   caller, and a spend limit when that is to be smaller than the daily one.
 * - `upkeepStatus` says where it stands, from what the last run found.
 */
import { createHash, randomUUID } from "node:crypto";
import type { SpecLocation } from "../documents/index.ts";
import { isAncestor, openRepository, readBlobs, resolveCommit } from "../git/index.ts";
import { fetchBranch, holdCommit, isBranchName, openUpkeepGit, remoteAddress, remoteNames, remoteTip, withoutCredentials } from "../git/upkeep.ts";
import type { LocalCopy } from "../git/upkeep.ts";
import { openModel } from "../model/index.ts";
import { RENEW_MODEL } from "../pipeline/renew.ts";
import { CONFIG_PATH } from "../project/index.ts";
import { RECHECK_MODEL } from "../checks/index.ts";
import type { Project } from "../project/index.ts";
import { LockHeldError } from "../write/index.ts";
import { PAUSED, codeCommits } from "./run.ts";
import type { UpkeepDue } from "./run.ts";
import { DEFAULT_DAILY_LIMIT_USD, MAX_DAILY_LIMIT_USD, MIN_DAILY_LIMIT_USD, sameDay, upkeepSpentToday, usd } from "./spend.ts";
import type { Spend } from "./spend.ts";
import { UpkeepStore, addressDigest } from "./store.ts";
import type { UpkeepSettings, UpkeepState } from "./store.ts";
import { removeLeftover } from "./worktree.ts";

export { MAX_PUSHES, runUpkeep } from "./run.ts";
export type { UpkeepDue, UpkeepOptions, UpkeepReport, UpkeepStep } from "./run.ts";
export { DEFAULT_DAILY_LIMIT_USD, MAX_DAILY_LIMIT_USD, MIN_DAILY_LIMIT_USD } from "./spend.ts";
export { UPKEEP_OUTCOMES, UpkeepStore } from "./store.ts";
export type { UpkeepOutcome } from "./store.ts";
export type { LocalCopy } from "../git/upkeep.ts";

export interface UpkeepTerms {
  readonly remote: string;
  readonly branch: string;
  /** Where it pushes to, without any credential. */
  readonly pushesTo: string;
  /** The commit it starts after: what is on the branch now is not audited. */
  readonly start: string;
  /** What turning it on agrees to, in whole sentences. */
  readonly sends: string;
  readonly commits: string;
  readonly pushes: string;
  readonly spends: string;
  readonly runs: string;
  /** Files never read, beside those .gitignore matches. */
  readonly exclude: readonly string[];
  readonly dailyLimitUsd: number;
  readonly address: string;
  /** Names all of this but the limit, which the person sets while reading it. Agreeing to the terms is giving it back. */
  readonly digest: string;
}

const checkedLimit = (limit: number): number => {
  if (!Number.isFinite(limit) || limit < MIN_DAILY_LIMIT_USD || limit > MAX_DAILY_LIMIT_USD) throw new Error(`the daily limit must be between ${usd(MIN_DAILY_LIMIT_USD)} and ${usd(MAX_DAILY_LIMIT_USD)}`);
  return limit;
};

const readable = (store: UpkeepStore): UpkeepSettings | null => {
  try {
    return store.settings();
  } catch {
    return null;
  }
};

/** Says what upkeep would do on a branch. Asks the remote whether it is there; fetches nothing and turns nothing on. Throws when it cannot be turned on. */
export async function describeUpkeep(project: Project, branch: string, options: { readonly remote?: string | undefined; readonly dailyLimitUsd?: number | undefined; readonly env?: NodeJS.ProcessEnv | undefined } = {}): Promise<UpkeepTerms> {
  // Reading the terms again never raises or lowers a limit set before.
  const dailyLimitUsd = checkedLimit(options.dailyLimitUsd ?? readable(new UpkeepStore(project, options.env))?.dailyLimitUsd ?? DEFAULT_DAILY_LIMIT_USD);
  if (!project.configured) throw new Error("there is no .speckeeper/project.toml here; run `speckeeper init` first");
  const repo = await openRepository(project.projectRoot);
  if (repo === null) throw new Error("upkeep follows a branch of a Git remote, and this folder is not in a Git repository");
  const remotes = await remoteNames(repo);
  if (remotes.length === 0) throw new Error("upkeep follows a branch of a Git remote, and this project has no remote; add one with `git remote add origin <address>`");
  const remote = options.remote ?? (remotes.length === 1 ? remotes[0]! : "origin");
  const address = remotes.includes(remote) ? await remoteAddress(repo, remote) : null;
  if (address === null) throw new Error(`there is no remote ${JSON.stringify(remote)}; name one with --remote: ${remotes.join(", ")}`);
  if (!(await isBranchName(repo, branch))) throw new Error(`${JSON.stringify(branch)} is not the name of a branch`);
  const start = await remoteTip(await openUpkeepGit(repo), remote, branch);
  if (start === null) throw new Error(`there is no branch ${branch} on ${remote}`);
  const model = openModel(project, { env: options.env });
  const pushesTo = withoutCredentials(address.push).split("\n").join(", ");
  const terms = {
    remote, branch, pushesTo, start, address: addressDigest(address), exclude: [...project.exclude],
    sends: `For each new range of commits: the changed code that a spec document covers, with the rules of that document and the commit messages, to ${model.model} (${model.provider}), the tests of rules that changed, or that changed themselves, with those rules, to ${RECHECK_MODEL}, and the code cited by stale rules to ${RENEW_MODEL}. Excluded and ignored files are never sent, and nobody is asked before sending.`,
    commits: "At most one commit a run, under your Git name and unsigned, with nothing in it but spec and evidence files. Observed rules are rewritten, added and retired; a confirmed rule that the code contradicts is only marked disputed.",
    pushes: `That commit goes straight to ${branch} on ${remote} (${pushesTo}), with the Git sign-in of this computer, without a pull request and never by force. Your own copy of ${branch} is moved forward when nothing in it would be lost.`,
    spends: "Nothing is sent that would take what upkeep spent today above the daily limit, at list price; with a subscription that is a cap on work, not on money. Commits left by then stay due, and the first run of the next day takes them up. Automatic sync has a limit of its own.",
    runs: "The workspace starts it by itself every few minutes while it runs, and `speckeeper upkeep` does whenever you or a scheduler start it.",
  };
  const digest = createHash("sha256").update(JSON.stringify({ ...terms, redactEnv: project.redact.env, redactPatterns: project.redact.patterns })).digest("hex").slice(0, 32);
  return { ...terms, dailyLimitUsd, digest };
}

/** Turns upkeep on as described, and fetches the branch for the first time. With it on for that branch already only the limit is taken over, and what was audited stays known. */
export async function turnOnUpkeep(project: Project, terms: UpkeepTerms, options: { readonly env?: NodeJS.ProcessEnv | undefined; readonly now?: (() => Date) | undefined } = {}): Promise<"on" | "already-on"> {
  const store = new UpkeepStore(project, options.env);
  const before = store.settings();
  if (before !== null && before.branch === terms.branch && before.remote === terms.remote && before.address === terms.address) {
    if (before.dailyLimitUsd !== terms.dailyLimitUsd) store.change({ dailyLimitUsd: terms.dailyLimitUsd });
    return "already-on";
  }
  const repo = await openRepository(project.projectRoot);
  if (repo === null) throw new Error("this folder is not in a Git repository");
  const tip = await fetchBranch(await openUpkeepGit(repo), terms.remote, terms.branch, store.refs.tip);
  if (!(await isAncestor(repo, terms.start, tip))) throw new Error(`${terms.branch} on ${terms.remote} was rewritten just now; try again`);
  const [config] = await readBlobs(repo, [{ commit: tip, path: CONFIG_PATH }]);
  if (!config) throw new Error(`${terms.branch} on ${terms.remote} has no ${CONFIG_PATH}, so there is no spec there to keep up; push it first`);
  const id = randomUUID();
  const time = (options.now?.() ?? new Date()).toISOString();
  store.turnOn(
    { schema: 1, id, projectRoot: project.projectRoot, remote: terms.remote, address: terms.address, branch: terms.branch, enabledAt: time, dailyLimitUsd: checkedLimit(terms.dailyLimitUsd), paused: false },
    { schema: 1, settings: id, audited: terms.start, auditedAt: time, tip, renewalDue: false, rechecked: terms.start, rechecksDue: false, pending: null, lastAttempt: null },
  );
  return "on";
}

/** Pauses or resumes upkeep, or changes its daily limit. A run under way obeys at its next step. Throws when upkeep is off. */
export function changeUpkeep(project: SpecLocation, changes: { readonly dailyLimitUsd?: number; readonly paused?: boolean }, options: { readonly env?: NodeJS.ProcessEnv | undefined } = {}): void {
  if (changes.dailyLimitUsd !== undefined) checkedLimit(changes.dailyLimitUsd);
  new UpkeepStore(project, options.env).change(changes);
}

/** Turns upkeep off and forgets what it had audited. A run under way pushes nothing more. False when it was off. */
export async function turnOffUpkeep(project: SpecLocation, options: { readonly env?: NodeJS.ProcessEnv | undefined } = {}): Promise<boolean> {
  const store = new UpkeepStore(project, options.env);
  let was: boolean;
  try {
    was = store.settings() !== null;
  } catch {
    // Unreadable: turning it off is how a person gets past that.
    was = true;
  }
  if (!was) return false;
  store.turnOff();
  const repo = await openRepository(project.projectRoot);
  if (repo === null) return true;
  try {
    const lock = store.lock();
    try {
      const git = await openUpkeepGit(repo);
      await removeLeftover(git, store, project);
      for (const ref of [store.refs.tip, store.refs.pending]) await holdCommit(git, ref, null);
    } finally {
      lock.release();
      store.turnOff();
    }
  } catch (e) {
    // The run under way cleans up after itself.
    if (!(e instanceof LockHeldError)) throw e;
  }
  return true;
}

/**
 * - `off`
 * - `paused`: by the person.
 * - `limit`: the daily limit stopped the last run, and it is still that day and that limit.
 * - `due`: there is something to do, or the last run did not finish and nobody knows.
 * - `waiting`: nothing was due when the branch was last fetched.
 */
export type UpkeepStanding = "off" | "paused" | "limit" | "due" | "waiting";

/** Runs that ended without settling what was due. */
const UNFINISHED: ReadonlySet<string> = new Set(["paused", "cancelled", "not-analyzed", "refused", "gap", "failed"]);

/** Whether the daily limit stopped the last run and would stop the next one as well: until the next day, or until the limit is changed. */
const limitHolds = (settings: UpkeepSettings, { lastAttempt }: UpkeepState, now: Date): boolean =>
  lastAttempt?.pausedBy === "daily-limit" && lastAttempt.limitUsd === settings.dailyLimitUsd && sameDay(new Date(lastAttempt.at), now);

/** Whether whoever starts upkeep by a clock should start it now, as far as the person and the limit are concerned. Reads two small files. */
export function upkeepWanted(project: SpecLocation, options: { readonly env?: NodeJS.ProcessEnv | undefined; readonly now?: (() => Date) | undefined } = {}): boolean {
  const store = new UpkeepStore(project, options.env);
  const settings = store.settings();
  return settings !== null && !settings.paused && !limitHolds(settings, store.state(settings), options.now?.() ?? new Date());
}

export interface UpkeepStatus {
  readonly command: "upkeep";
  readonly enabled: boolean;
  readonly standing: UpkeepStanding;
  /** Why something stays due, or why it is paused; null when there is nothing to say. */
  readonly reason: string | null;
  readonly remote: string | null;
  readonly branch: string | null;
  readonly enabledAt: string | null;
  readonly dailyLimitUsd: number | null;
  /** By upkeep alone, by local time. */
  readonly spentToday: Spend;
  /** Everything up to this commit has been audited. */
  readonly audited: string | null;
  readonly auditedAt: string | null;
  /** The newest commit of the branch when it was last fetched; there may be newer ones. */
  readonly tip: string | null;
  /** What is still to do, as far as is known. */
  readonly due: UpkeepDue;
  readonly lastAttempt: UpkeepState["lastAttempt"];
  /** The developer's copy of the branch, when it could not be brought along and is still behind. */
  readonly localBehind: Extract<LocalCopy, { kind: "left" }> | null;
}

/** Where upkeep stands. Reads only; fetches nothing. */
export async function upkeepStatus(project: SpecLocation, options: { readonly env?: NodeJS.ProcessEnv | undefined; readonly now?: (() => Date) | undefined } = {}): Promise<UpkeepStatus> {
  const store = new UpkeepStore(project, options.env);
  const settings = store.settings();
  const now = options.now?.() ?? new Date();
  if (settings === null) {
    return { command: "upkeep", enabled: false, standing: "off", reason: null, remote: null, branch: null, enabledAt: null, dailyLimitUsd: null, spentToday: { usd: 0, unknown: false }, audited: null, auditedAt: null, tip: null, due: { commits: 0, renewal: false, rechecks: false }, lastAttempt: null, localBehind: null };
  }
  const state = store.state(settings);
  const { lastAttempt, audited, tip } = state;
  const [repo, spentToday] = await Promise.all([openRepository(project.projectRoot), upkeepSpentToday(project, now)]);
  // A range that cannot be counted, as after a force-push or without the repository, is not nothing.
  let commits = 1;
  let localBehind: UpkeepStatus["localBehind"] = null;
  if (repo !== null) {
    commits = await codeCommits(repo, audited, tip).catch(() => 1);
    const local = lastAttempt?.local ?? null;
    if (local?.kind === "left") {
      const at = await resolveCommit(repo, `refs/heads/${settings.branch}`);
      if (at !== null && !(await isAncestor(repo, audited, at))) localBehind = local;
    }
  }
  const due = { commits, renewal: state.renewalDue, rechecks: state.rechecksDue };
  const unfinished = lastAttempt !== null && UNFINISHED.has(lastAttempt.outcome);
  const standing = settings.paused ? "paused" : limitHolds(settings, state, now) ? "limit" : unfinished || commits > 0 || due.renewal || due.rechecks ? "due" : "waiting";
  const reason = standing === "paused" ? PAUSED : standing === "waiting" ? null : unfinished ? lastAttempt.reason : (lastAttempt?.left ?? null);
  return { command: "upkeep", enabled: true, standing, reason, remote: settings.remote, branch: settings.branch, enabledAt: settings.enabledAt, dailyLimitUsd: settings.dailyLimitUsd, spentToday, audited, auditedAt: state.auditedAt, tip, due, lastAttempt, localBehind };
}
