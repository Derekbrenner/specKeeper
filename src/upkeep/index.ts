/**
 * Upkeep: the spec follows a branch of the Git remote without being asked
 * (specs/keeper/upkeep.md). A person turns it on for one branch; from then
 * on `runUpkeep`, started by a person, a scheduler or the workspace, audits
 * what reached that branch and pushes the spec updates to it.
 *
 * - `describeUpkeep` says what turning it on means, `turnOnUpkeep` does it
 *   for exactly what was described, `turnOffUpkeep` ends it.
 * - `runUpkeep` does the audit that is due. It takes a spend limit and an
 *   abort signal from its caller.
 * - `upkeepStatus` says where it stands, from what the last run found.
 */
import { randomUUID } from "node:crypto";
import { isAncestor, openRepository, readBlobs, resolveCommit } from "../git/index.ts";
import { fetchBranch, holdCommit, isBranchName, openUpkeepGit, remoteAddress, remoteNames, remoteTip, withoutCredentials } from "../git/upkeep.ts";
import type { LocalCopy } from "../git/upkeep.ts";
import { openModel } from "../model/index.ts";
import { RENEW_MODEL } from "../pipeline/renew.ts";
import { CONFIG_PATH } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { LockHeldError } from "../write/index.ts";
import { codeCommits } from "./run.ts";
import { UpkeepStore, addressDigest } from "./store.ts";
import type { UpkeepState } from "./store.ts";
import { removeLeftover } from "./worktree.ts";

export { MAX_PUSHES, runUpkeep } from "./run.ts";
export type { UpkeepOptions, UpkeepReport, UpkeepStep } from "./run.ts";
export { UPKEEP_OUTCOMES } from "./store.ts";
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
  readonly runs: string;
  readonly address: string;
}

/** Says what upkeep would do on a branch. Asks the remote whether it is there; fetches nothing and turns nothing on. Throws when it cannot be turned on. */
export async function describeUpkeep(project: Project, branch: string, options: { readonly remote?: string | undefined; readonly env?: NodeJS.ProcessEnv | undefined } = {}): Promise<UpkeepTerms> {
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
  return {
    remote, branch, pushesTo, start, address: addressDigest(address),
    sends: `For each new range of commits: the changed code that a spec document covers, with the rules of that document and the commit messages, to ${model.model} (${model.provider}), and the code cited by stale rules to ${RENEW_MODEL}. Excluded and ignored files are never sent, and nobody is asked before sending.`,
    commits: "At most one commit a run, under your Git name and unsigned, with nothing in it but spec and evidence files. Observed rules are rewritten, added and retired; a confirmed rule that the code contradicts is only marked disputed.",
    pushes: `That commit goes straight to ${branch} on ${remote} (${pushesTo}), with the Git sign-in of this computer, without a pull request and never by force. Your own copy of ${branch} is moved forward when nothing in it would be lost.`,
    runs: "It works whenever `speckeeper upkeep` is started, by you or a scheduler. It does not start itself.",
  };
}

/** Turns upkeep on as described, and fetches the branch for the first time. With it on for that branch already nothing changes, and what was audited stays known. */
export async function turnOnUpkeep(project: Project, terms: UpkeepTerms, options: { readonly env?: NodeJS.ProcessEnv | undefined; readonly now?: (() => Date) | undefined } = {}): Promise<"on" | "already-on"> {
  const store = new UpkeepStore(project, options.env);
  const before = store.settings();
  if (before !== null && before.branch === terms.branch && before.remote === terms.remote && before.address === terms.address) return "already-on";
  const repo = await openRepository(project.projectRoot);
  if (repo === null) throw new Error("this folder is not in a Git repository");
  const tip = await fetchBranch(await openUpkeepGit(repo), terms.remote, terms.branch, store.refs.tip);
  if (!(await isAncestor(repo, terms.start, tip))) throw new Error(`${terms.branch} on ${terms.remote} was rewritten just now; try again`);
  const [config] = await readBlobs(repo, [{ commit: tip, path: CONFIG_PATH }]);
  if (!config) throw new Error(`${terms.branch} on ${terms.remote} has no ${CONFIG_PATH}, so there is no spec there to keep up; push it first`);
  const id = randomUUID();
  const time = (options.now?.() ?? new Date()).toISOString();
  store.turnOn(
    { schema: 1, id, projectRoot: project.projectRoot, remote: terms.remote, address: terms.address, branch: terms.branch, enabledAt: time },
    { schema: 1, settings: id, audited: terms.start, auditedAt: time, tip, renewalDue: false, pending: null, lastAttempt: null },
  );
  return "on";
}

/** Turns upkeep off and forgets what it had audited. A run under way pushes nothing more. False when it was off. */
export async function turnOffUpkeep(project: Project, options: { readonly env?: NodeJS.ProcessEnv | undefined } = {}): Promise<boolean> {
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

export interface UpkeepStatus {
  readonly command: "upkeep";
  readonly enabled: boolean;
  readonly remote: string | null;
  readonly branch: string | null;
  readonly enabledAt: string | null;
  /** Everything up to this commit has been audited. */
  readonly audited: string | null;
  readonly auditedAt: string | null;
  /** The newest commit of the branch when it was last fetched; there may be newer ones. */
  readonly tip: string | null;
  /** What is still to do, as far as is known. */
  readonly due: { readonly commits: number; readonly renewal: boolean };
  readonly lastAttempt: UpkeepState["lastAttempt"];
  /** The developer's copy of the branch, when it could not be brought along and is still behind. */
  readonly localBehind: Extract<LocalCopy, { kind: "left" }> | null;
}

/** Where upkeep stands. Reads only; fetches nothing. */
export async function upkeepStatus(project: Project, options: { readonly env?: NodeJS.ProcessEnv | undefined } = {}): Promise<UpkeepStatus> {
  const store = new UpkeepStore(project, options.env);
  const settings = store.settings();
  if (settings === null) return { command: "upkeep", enabled: false, remote: null, branch: null, enabledAt: null, audited: null, auditedAt: null, tip: null, due: { commits: 0, renewal: false }, lastAttempt: null, localBehind: null };
  const state = store.state(settings);
  const { lastAttempt, audited, tip } = state;
  const repo = await openRepository(project.projectRoot);
  let commits = 0;
  let localBehind: UpkeepStatus["localBehind"] = null;
  if (repo !== null) {
    // A range that cannot be counted, as after a force-push, is not nothing.
    commits = await codeCommits(repo, audited, tip).catch(() => 1);
    const local = lastAttempt?.local ?? null;
    if (local?.kind === "left") {
      const at = await resolveCommit(repo, `refs/heads/${settings.branch}`);
      if (at !== null && !(await isAncestor(repo, audited, at))) localBehind = local;
    }
  }
  return { command: "upkeep", enabled: true, remote: settings.remote, branch: settings.branch, enabledAt: settings.enabledAt, audited, auditedAt: state.auditedAt, tip, due: { commits, renewal: state.renewalDue }, lastAttempt, localBehind };
}
