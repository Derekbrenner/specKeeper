/**
 * The Git commands that change something: fetch, a worktree, one commit, a
 * push and a fast-forward. For upkeep alone, once a person has turned it on
 * (GIT-01, APP-01); every other command keeps to the read-only questions of
 * `index.ts`.
 *
 * What holds for all of them:
 * - Nobody is asked anything (UPKEEP-05). Git, its credential helper and SSH
 *   use the sign-in the machine has, or fail. No credential is read, stored
 *   or shown: one written into a remote's address is cut from every message.
 * - No hook of the person's or the project's runs. A hook expects a working
 *   checkout with its dependencies installed, may change files or ask
 *   something, and here there is a bare worktree and nobody watching. The
 *   commit holds only spec and evidence files. Hooks on the server still
 *   decide what the branch takes.
 * - Commits are not signed: a signature is the person's own word, and signing
 *   may ask for a passphrase. A branch that wants signed commits refuses the
 *   push and says so.
 * - Nothing is ever forced on a remote or a branch.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { FIXED, GitError, changedFiles, gitEnv, isAncestor, runGit } from "./index.ts";
import type { GitRepository } from "./index.ts";

const FETCH_TIMEOUT_MS = 5 * 60_000;
const LOCAL_TIMEOUT_MS = 10 * 60_000;

/** Without what a remote's address may carry in front of its host. */
export const withoutCredentials = (text: string): string => text.replace(/\/\/[^/@\s]+@/g, "//");

/** A repository upkeep may change, with the settings every change is made under. */
export interface UpkeepGit {
  readonly repo: GitRepository;
  readonly settings: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

interface Output {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}
/** A sparse checkout is the person's own; upkeep's worktree has to hold the specs. */
const NOT_SPARSE = ["-c", "core.sparseCheckout=false"];

interface RunOptions {
  readonly cwd?: string;
  /** In the developer's own checkout, where every file has to come out as they are used to: large files kept elsewhere are then fetched as well, and a sparse checkout stays sparse. */
  readonly whole?: boolean;
  readonly input?: string;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number;
}

export async function openUpkeepGit(repo: GitRepository): Promise<UpkeepGit> {
  const config = async (...args: string[]): Promise<string[]> => {
    const result = await runGit(repo.root, ["config", "-z", ...args]);
    return result !== null && result.code === 0 ? result.stdout.split("\0").filter((v) => v !== "") : [];
  };
  const env = gitEnv();
  // In a partial clone the files of a new commit have to be fetched.
  delete env["GIT_NO_LAZY_FETCH"];
  Object.assign(env, { GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never", GCM_INTERACTIVE: "never", GIT_EDITOR: "true", GIT_LFS_SKIP_SMUDGE: "1" });
  const ssh = env["GIT_SSH_COMMAND"] ?? (await config("--get", "core.sshCommand"))[0] ?? (env["GIT_SSH"] ? null : "ssh");
  // SSH asks on the terminal by itself. A program that is not plainly ssh may not know the option.
  if (ssh !== null && /(?:^|[/\\])ssh(?:\.exe)?["']?(?:\s|$)/.test(ssh)) env["GIT_SSH_COMMAND"] = `${ssh} -oBatchMode=yes`;
  // Newer versions of Git also take hooks from the settings, each switched off by its name.
  const hooks = (await config("--name-only", "--get-regexp", "^hook\\..*\\.(command|event)$")).map((key) => key.slice(0, key.lastIndexOf(".")));
  const settings = [
    `core.hooksPath=${devNull}`,
    ...[...new Set(hooks)].map((name) => `${name}.enabled=false`),
    "gc.auto=0",
    "maintenance.auto=false",
    "commit.gpgSign=false",
    "push.gpgSign=false",
  ];
  return { repo, env, settings: settings.flatMap((s) => ["-c", s]) };
}

function run(git: UpkeepGit, args: readonly string[], options: RunOptions = {}): Promise<Output> {
  const { GIT_LFS_SKIP_SMUDGE: _, ...whole } = git.env;
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      [...FIXED, ...git.settings, ...(options.whole ? [] : NOT_SPARSE), ...args],
      { cwd: options.cwd ?? git.repo.root, env: options.whole ? whole : git.env, maxBuffer: 256 * 1024 * 1024, encoding: "utf8", timeout: options.timeoutMs ?? LOCAL_TIMEOUT_MS, ...(options.signal ? { signal: options.signal } : {}) },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr });
        if (options.signal?.aborted) return reject(error);
        if (typeof error.code === "number") return resolve({ code: error.code, stdout, stderr });
        reject(new GitError(error.killed ? `git ${args[0]} took too long and was stopped` : withoutCredentials(`git ${args[0]} failed: ${error.message}`)));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}

/** What Git said, short enough to show and without its advice. */
function said({ stderr }: Output): string {
  const lines = withoutCredentials(stderr).split("\n").map((l) => l.trim()).filter((l) => l !== "" && !/^(hint:|To |remote:\s*$)/.test(l));
  return lines.join("; ").slice(0, 1000) || "no reason was given";
}

async function must(git: UpkeepGit, args: readonly string[], options: RunOptions = {}): Promise<string> {
  const result = await run(git, args, options);
  if (result.code !== 0) throw new GitError(`git ${args[0]} failed: ${said(result)}`);
  return result.stdout;
}

const lines = (text: string): string[] => text.split("\n").filter((l) => l !== "");
const paths = (text: string): string[] => text.split("\0").filter((p) => p !== "");

// --- The remote ---------------------------------------------------------------

/** The names of the remotes, such as `origin`. */
export async function remoteNames(repo: GitRepository): Promise<string[]> {
  const result = await runGit(repo.root, ["remote"]);
  return result !== null && result.code === 0 ? lines(result.stdout) : [];
}

/** Where a remote is fetched from and pushed to, as configured; null when there is no such remote. A push goes to every address of `push`, one to a line. May hold a credential: never store or show it as it is. */
export async function remoteAddress(repo: GitRepository, remote: string): Promise<{ readonly fetch: string; readonly push: string } | null> {
  const [fetch, push] = await Promise.all([runGit(repo.root, ["remote", "get-url", "--", remote]), runGit(repo.root, ["remote", "get-url", "--push", "--all", "--", remote])]);
  if (fetch === null || push === null || fetch.code !== 0 || push.code !== 0) return null;
  return { fetch: fetch.stdout.trim(), push: push.stdout.trim() };
}

export async function isBranchName(repo: GitRepository, name: string): Promise<boolean> {
  if (name === "" || name.startsWith("-")) return false;
  return (await runGit(repo.root, ["check-ref-format", `refs/heads/${name}`]))?.code === 0;
}

/** The newest commit of a branch on the remote, only asked for and not fetched; null when there is no such branch. */
export async function remoteTip(git: UpkeepGit, remote: string, branch: string): Promise<string | null> {
  const out = await must(git, ["ls-remote", "--quiet", remote, `refs/heads/${branch}`], { timeoutMs: FETCH_TIMEOUT_MS });
  return lines(out).map((l) => l.split("\t")).find(([, name]) => name === `refs/heads/${branch}`)?.[0] ?? null;
}

/**
 * Fetches one branch into `ref`, a name of upkeep's own, and returns its
 * newest commit. Writes no FETCH_HEAD, tag or local branch; the
 * remote-tracking branch moves as with any fetch.
 */
export async function fetchBranch(git: UpkeepGit, remote: string, branch: string, ref: string, signal?: AbortSignal): Promise<string> {
  await must(git, ["fetch", "--quiet", "--no-tags", "--no-prune", "--no-write-fetch-head", "--no-recurse-submodules", remote, `+refs/heads/${branch}:${ref}`], { signal, timeoutMs: FETCH_TIMEOUT_MS });
  return (await must(git, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
}

/** Keeps a commit from being tidied away under a name of upkeep's own; null lets go of it. */
export async function holdCommit(git: UpkeepGit, ref: string, commit: string | null): Promise<void> {
  if (commit !== null) await must(git, ["update-ref", ref, commit]);
  else await run(git, ["update-ref", "-d", ref]);
}

export type PushResult =
  | { readonly kind: "pushed" }
  /** The branch has commits the pushed one does not contain. */
  | { readonly kind: "moved" }
  /** For any other reason: a protected branch, no permission, no network. */
  | { readonly kind: "refused"; readonly reason: string };

/**
 * Pushes one commit to a branch that is still at `expected`, which the commit
 * was made on (UPKEEP-05). So it is always an ordinary fast-forward: the lease
 * forces nothing, it only refuses more. Without it the push would bring back
 * commits that somebody took off the branch during the audit.
 */
export async function pushCommit(git: UpkeepGit, remote: string, commit: string, branch: string, expected: string): Promise<PushResult> {
  if (!(await isAncestor(git.repo, expected, commit))) return { kind: "refused", reason: `the commit is not on top of ${expected.slice(0, 12)}` };
  let result: Output;
  try {
    result = await run(git, ["push", "--porcelain", "--no-force", `--force-with-lease=refs/heads/${branch}:${expected}`, "--no-verify", "--no-follow-tags", "--recurse-submodules=no", remote, `${commit}:refs/heads/${branch}`], { timeoutMs: FETCH_TIMEOUT_MS });
  } catch (e) {
    return { kind: "refused", reason: e instanceof Error ? e.message : String(e) };
  }
  if (result.code === 0) return { kind: "pushed" };
  const verdict = lines(result.stdout).find((l) => l.startsWith("!"))?.split("\t")[2] ?? "";
  // Also when another push was taken between the look and the write on the remote's side.
  if (/fetch first|non-fast-forward|stale info|cannot lock ref|failed to update ref|incorrect old value/.test(verdict)) return { kind: "moved" };
  const remarks = lines(withoutCredentials(result.stderr)).flatMap((l) => (/^remote:\s*\S/.test(l) ? [l.replace(/^remote:\s*/, "").trim()] : []));
  const reason = [verdict.replace(/^\[[^\]]*\]\s*/, "").replace(/^\((.*)\)$/, "$1"), ...remarks].filter((p) => p !== "").join("; ");
  return { kind: "refused", reason: (reason || said(result)).slice(0, 1000) };
}

// --- Worktrees ------------------------------------------------------------------

export interface WorktreeEntry {
  readonly path: string;
  /** The full name of the branch checked out there; null when HEAD is detached. */
  readonly branch: string | null;
  /** The reason it was locked with; null when it is not locked. */
  readonly locked: string | null;
}

export async function listWorktrees(git: UpkeepGit): Promise<WorktreeEntry[]> {
  const out = await must(git, ["worktree", "list", "--porcelain"]);
  return out.split("\n\n").flatMap((block) => {
    const fields = lines(block);
    const value = (name: string): string | null => {
      const field = fields.find((f) => f === name || f.startsWith(`${name} `));
      return field === undefined ? null : field.slice(name.length + 1);
    };
    const path = value("worktree");
    return path === null ? [] : [{ path, branch: value("branch"), locked: value("locked") }];
  });
}

/** A new worktree at a commit, with no branch, locked with a reason that says whose it is. */
export async function addWorktree(git: UpkeepGit, path: string, commit: string, reason: string, signal?: AbortSignal): Promise<void> {
  await must(git, ["worktree", "add", "--quiet", "--detach", "--lock", "--reason", reason, path, commit], { signal });
}

/** Forgets a worktree whose folder has been deleted. The caller has made sure that it is upkeep's own. */
export async function forgetWorktree(git: UpkeepGit, path: string): Promise<void> {
  await must(git, ["worktree", "remove", "--force", "--force", path]);
}

/** Puts the worktree at a commit, and over it the named files as another commit has them. */
export async function resetWorktree(git: UpkeepGit, cwd: string, commit: string, carried: { readonly commit: string; readonly files: readonly string[] } | null): Promise<void> {
  await must(git, ["checkout", "--quiet", "--force", "--detach", commit], { cwd });
  await must(git, ["clean", "--quiet", "--force", "-d"], { cwd });
  if (carried !== null && carried.files.length > 0) await must(git, ["restore", "--source", carried.commit, "--worktree", "--", ...carried.files], { cwd });
}

/**
 * Commits exactly these files, relative to `worktree.root`, on top of the
 * commit the worktree is at. Null when none of them differs from it. Throws
 * when anything else would be in the commit.
 */
export async function commitFilesOnly(git: UpkeepGit, worktree: GitRepository, files: readonly string[], message: string): Promise<string | null> {
  const cwd = worktree.root;
  if (files.length === 0) return null;
  await must(git, ["add", "--", ...files], { cwd });
  const staged = paths(await must(git, ["diff", "--cached", "--name-only", "--no-renames", "--no-relative", "-z"], { cwd }));
  if (staged.length === 0) return null;
  const allowed = new Set(files.map((f) => worktree.prefix + f));
  const other = staged.find((p) => !allowed.has(p));
  if (other !== undefined) throw new GitError(`${other} would be in the commit too, so nothing was committed`);
  await must(git, ["commit", "--quiet", "--no-verify", "--cleanup=verbatim", "--file=-"], { cwd, input: message });
  return (await must(git, ["rev-parse", "HEAD"], { cwd })).trim();
}

// --- The developer's copy of the branch (UPKEEP-10) ----------------------------------

export type LocalCopy =
  /** There is no local branch of that name. */
  | { readonly kind: "none" }
  /** It has the commit already. */
  | { readonly kind: "current" }
  | { readonly kind: "moved"; readonly from: string; readonly to: string }
  /** Left as it is: why, and what to run to catch up. */
  | { readonly kind: "left"; readonly reason: string; readonly suggest: string };

/** Whether a rebase or a bisect in some worktree will come back to the branch: Git shows HEAD as detached meanwhile. */
function inUseUnseen(commonDir: string, branch: string): boolean {
  const worktrees = join(commonDir, "worktrees");
  const dirs = [commonDir, ...(existsSync(worktrees) ? readdirSync(worktrees).map((n) => join(worktrees, n)) : [])];
  const holds = (file: string): boolean => {
    try {
      const name = readFileSync(file, "utf8").trim();
      return name === `refs/heads/${branch}` || name === branch;
    } catch {
      return false;
    }
  };
  return dirs.some((d) => ["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"].some((f) => holds(join(d, f))));
}

/**
 * Moves the local branch forward to `commit` when nothing would be lost: no
 * commit of its own, and where it is checked out no edit, staged change or
 * untracked file in the way. Otherwise it changes nothing at all. `guard`
 * runs the move in a checkout, or gives a reason not to.
 */
export async function fastForward(git: UpkeepGit, remote: string, branch: string, commit: string, guard: (checkout: string, move: () => Promise<LocalCopy>) => Promise<LocalCopy>): Promise<LocalCopy> {
  const { repo } = git;
  const name = `refs/heads/${branch}`;
  const at = await run(git, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]);
  if (at.code !== 0) return { kind: "none" };
  const from = at.stdout.trim();
  if (await isAncestor(repo, commit, from)) return { kind: "current" };
  const setting = async (key: string): Promise<string> => (await run(git, ["config", "--get", `branch.${branch}.${key}`])).stdout.trim();
  const [upstream, merge] = await Promise.all([setting("remote"), setting("merge")]);
  if ((upstream !== "" && upstream !== remote) || (merge !== "" && merge !== name)) {
    return { kind: "left", reason: `the local ${branch} follows another branch than ${branch} on ${remote}`, suggest: `git fetch ${remote} ${branch}` };
  }
  const checkout = (await listWorktrees(git)).find((w) => w.branch === name) ?? null;
  const pull = checkout === null ? `git switch ${branch} && git pull --rebase` : "git pull --rebase";
  if (!(await isAncestor(repo, from, commit))) return { kind: "left", reason: `the local ${branch} has commits that are not on ${remote}`, suggest: pull };
  if (checkout === null) {
    const common = (await must(git, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
    if (inUseUnseen(common, branch)) return { kind: "left", reason: `a rebase or bisect of ${branch} is under way`, suggest: pull };
    // Moves only from the commit just looked at.
    const moved = await run(git, ["update-ref", "-m", "speckeeper upkeep: fast-forward", name, commit, from]);
    return moved.code === 0 ? { kind: "moved", from, to: commit } : { kind: "left", reason: `the local ${branch} could not be moved: ${said(moved)}`, suggest: pull };
  }
  return guard(checkout.path, async () => {
    // Git refuses, and changes nothing, when an edit, a staged change or an untracked file would be overwritten; ignored files count too.
    const merged = await run(git, ["merge", "--quiet", "--ff-only", "--no-squash", "--no-autostash", "--no-stat", "--no-overwrite-ignore", commit], { cwd: checkout.path, whole: true });
    if (merged.code === 0) return { kind: "moved", from, to: commit };
    const edited = /would be overwritten|not uptodate|untracked working tree files/i.test(merged.stderr);
    return edited
      ? { kind: "left", reason: `${branch} is checked out with edits to files that changed; commit or stash them first`, suggest: pull }
      : { kind: "left", reason: `the checked-out ${branch} could not be moved: ${said(merged)}`, suggest: pull };
  });
}

/** The files below the project root that `commit` changed on top of `base`. */
export const filesBetween = async (repo: GitRepository, base: string, commit: string): Promise<string[]> => (await changedFiles(repo, base, commit)).map((f) => f.path);
