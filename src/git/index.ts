import { execFile, spawn } from "node:child_process";

/**
 * Read-only questions to Git. Nothing here stages, commits, fetches or
 * switches branches: the few commands that do are in `upkeep.ts`, for upkeep
 * alone. `git` runs with an argument array and no shell.
 */

/** The revision reported when there is no repository or no commit yet (NEW-01). */
export const UNKNOWN_REVISION = "unknown";

export class GitError extends Error {}

export interface GitRepository {
  /** The directory commands run in: the project root. */
  readonly root: string;
  /** Path from the top of the repository to `root`, empty or ending in a slash. */
  readonly prefix: string;
}

interface GitOutput {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Variables that would point Git at another repository, as they do inside a hook. */
const REDIRECTING = /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|PREFIX|CEILING_DIRECTORIES|CONFIG.*|.*_PATHSPECS)$/;

/** Before every command: no lock taken for a mere look, no pager, no pattern in a path, no helper process. */
export const FIXED = ["--no-optional-locks", "--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false"];

export function gitEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(source).filter(([k]) => !REDIRECTING.test(k)));
  // No lazy fetch: in a partial clone a missing object stays missing instead of going to the network.
  return { ...env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" };
}

/** Runs a read-only git command, with `input` on its stdin. Resolves to null when git is not installed. */
export function runGit(cwd: string, args: readonly string[], input = ""): Promise<GitOutput | null> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      [...FIXED, ...args],
      { cwd, env: gitEnv(), maxBuffer: 256 * 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr });
        // ENOENT is also what a missing working directory gives; that is a caller's mistake.
        if (error.code === "ENOENT" && error.syscall?.startsWith("spawn")) return resolve(null);
        if (typeof error.code === "number") return resolve({ code: error.code, stdout, stderr });
        reject(new GitError(`git ${args[0]} failed: ${error.message}`));
      },
    );
    child.stdin?.on("error", () => {}); // An early exit is reported above.
    child.stdin?.end(input);
  });
}

async function git(repo: GitRepository, args: readonly string[]): Promise<string> {
  const result = await runGit(repo.root, args);
  if (result === null) throw new GitError("git is not installed");
  if (result.code !== 0) throw new GitError(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/**
 * The repository whose working tree `root` is in; null when there is none or
 * git is not installed. Any other failure, such as a repository Git refuses
 * to trust, throws rather than passing for a folder without Git.
 */
export async function openRepository(root: string): Promise<GitRepository | null> {
  const result = await runGit(root, ["rev-parse", "--is-inside-work-tree", "--show-prefix"]);
  if (result === null) return null;
  if (result.code !== 0) {
    if (/not a git repository|must be run in a work tree/i.test(result.stderr)) return null;
    throw new GitError(`git cannot read the repository: ${result.stderr.trim()}`);
  }
  const [inside, ...prefix] = result.stdout.replace(/\n$/, "").split("\n");
  return inside === "true" ? { root, prefix: prefix.join("\n") } : null;
}

/** The commit HEAD names, or "unknown" without a repository or before the first commit. */
export async function headCommit(repo: GitRepository | null): Promise<string> {
  if (repo === null) return UNKNOWN_REVISION;
  const result = await runGit(repo.root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  return result !== null && result.code === 0 ? result.stdout.trim() : UNKNOWN_REVISION;
}

/** Which of these paths, relative to the project root, are in Git's index. */
export async function trackedPaths(repo: GitRepository, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const out = await git(repo, ["ls-files", "-z", "--", ...paths]);
  return new Set(out.split("\0").filter((p) => p !== ""));
}

export async function isTracked(repo: GitRepository, path: string): Promise<boolean> {
  return (await trackedPaths(repo, [path])).has(path);
}

/**
 * Whether Git can restore a file as it is now. `untracked` covers ignored
 * files too: in both cases Git holds no copy.
 */
export type FileState = "clean" | "modified" | "untracked";

/** The state of each path, relative to the project root, against HEAD. Staged changes count as modified. */
export async function fileStates(repo: GitRepository, paths: readonly string[]): Promise<Map<string, FileState>> {
  if (paths.length === 0) return new Map();
  const [tracked, status] = await Promise.all([
    trackedPaths(repo, paths),
    git(repo, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no", "--", ...paths]),
  ]);
  const modified = new Set<string>();
  for (const entry of status.split("\0")) {
    // "XY path", with the path relative to the top of the repository.
    const path = entry.slice(3);
    if (path.startsWith(repo.prefix)) modified.add(path.slice(repo.prefix.length));
  }
  return new Map(
    paths.map((p): [string, FileState] => [p, modified.has(p) ? "modified" : tracked.has(p) ? "clean" : "untracked"]),
  );
}

/** True when the file has content HEAD does not, so Git could not bring it back (APP-04). */
export async function hasUncommittedChanges(repo: GitRepository, path: string): Promise<boolean> {
  return (await fileStates(repo, [path])).get(path) !== "clean";
}

/** Those of these paths that Git does not ignore, whether tracked or not (PRV-01). */
export async function notIgnored(repo: GitRepository, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const out = await git(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths]);
  return new Set(out.split("\0").filter((p) => p !== ""));
}

/** A file in a commit. `commit` is a full commit ID and `path` is relative to the project root. */
export interface BlobRef {
  readonly commit: string;
  readonly path: string;
}

/**
 * The bytes of files as committed, in the order asked for, with one git
 * process. Null for a commit or file that is not there, or not a file.
 */
export async function readBlobs(repo: GitRepository, refs: readonly BlobRef[]): Promise<(Buffer | null)[]> {
  if (refs.length === 0) return [];
  const names = refs.map((r) => `${r.commit}:${repo.prefix}${r.path}`);
  // The request is one name a line.
  if (names.some((n) => /[\r\n]/.test(n))) throw new GitError("a path to read contains a line break");
  const out = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", [...FIXED, "cat-file", "--batch"], { cwd: repo.root, env: gitEnv(), stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.on("error", (e) => reject(new GitError(`git cat-file failed: ${e.message}`)));
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new GitError(`git cat-file failed with code ${code}`))));
    child.stdin.on("error", () => {}); // An early exit is reported by `close`.
    child.stdin.end(names.join("\n") + "\n");
  });
  let at = 0;
  return names.map(() => {
    const end = out.indexOf(0x0a, at);
    if (end < 0) throw new GitError("git cat-file gave too little output");
    const header = /^[0-9a-f]+ (\w+) (\d+)$/.exec(out.toString("utf8", at, end));
    at = end + 1;
    if (!header) return null;
    const start = at;
    at += Number(header[2]) + 1;
    return header[1] === "blob" ? out.subarray(start, at - 1) : null;
  });
}

/**
 * Those of these paths a .gitignore rule matches, tracked or not, whether or
 * not the file is still there. Stricter than `notIgnored`, for deciding what
 * may be read from a commit and sent (PRV-01).
 */
export async function matchedByIgnore(repo: GitRepository, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  // This command refuses --literal-pathspecs. "./" in front keeps a name such as ":x" from meaning anything else.
  const result = await runGit(repo.root, ["--no-literal-pathspecs", "check-ignore", "-z", "--no-index", "--stdin"], paths.map((p) => `./${p}\0`).join(""));
  if (result === null) throw new GitError("git is not installed");
  // 0: some match, 1: none does.
  if (result.code > 1) throw new GitError(`git check-ignore failed: ${result.stderr.trim()}`);
  return new Set(result.stdout.split("\0").filter((p) => p !== "").map((p) => p.slice(2)));
}

/** Those of these paths that are plain files in the commit: not links, submodules or directories. */
export async function regularFilesAt(repo: GitRepository, commit: string, paths: readonly string[]): Promise<Set<string>> {
  const files = new Set<string>();
  // Not all at once: a command line has a limit.
  for (let i = 0; i < paths.length; i += 500) {
    const out = await git(repo, ["ls-tree", "-z", commit, "--", ...paths.slice(i, i + 500)]);
    for (const entry of out.split("\0")) {
      const [info, path] = entry.split("\t", 2);
      if (path !== undefined && /^100\d{3} blob /.test(info!)) files.add(path);
    }
  }
  return files;
}

// ---------------------------------------------------------------------------
// Ranges, for `speckeeper sync` (GIT-01, GIT-02, GIT-07). Still read-only.
// ---------------------------------------------------------------------------

/** The checked-out branch, as `main`; null when HEAD is detached or there is no commit yet to name one by. */
export async function currentBranch(repo: GitRepository): Promise<string | null> {
  const result = await runGit(repo.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const name = result !== null && result.code === 0 ? result.stdout.trim() : "";
  return name === "" ? null : name;
}

/** The full ID of the commit a name stands for; null when it names none. A name that could pass for an option names none. */
export async function resolveCommit(repo: GitRepository, revision: string): Promise<string | null> {
  if (revision === "" || revision.startsWith("-") || /[\0\r\n]/.test(revision)) return null;
  const result = await runGit(repo.root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`]);
  const id = result !== null && result.code === 0 ? result.stdout.trim() : "";
  return /^[0-9a-f]{40,64}$/.test(id) ? id : null;
}

/** Whether `ancestor` is `descendant` or one of the commits before it. False for a commit the repository no longer has. */
export async function isAncestor(repo: GitRepository, ancestor: string, descendant: string): Promise<boolean> {
  const result = await runGit(repo.root, ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result === null) throw new GitError("git is not installed");
  return result.code === 0;
}

/** How many commits `to` has that `from` has not. */
export async function countCommits(repo: GitRepository, from: string, to: string): Promise<number> {
  return Number((await git(repo, ["rev-list", "--count", `${from}..${to}`])).trim());
}

/** What became of a file between two commits. A rename is a deletion and an addition (GIT-02: trees, not history). */
export interface ChangedFile {
  /** Relative to the project root. */
  readonly path: string;
  readonly status: "added" | "modified" | "deleted";
  /** True when Git holds either side as binary, so there are no lines to compare. */
  readonly binary: boolean;
}

/** No setting of the person's may change what a diff looks like: its text is recorded and digested. */
const PLAIN_DIFF = ["--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--relative", "--diff-algorithm=myers", "--inter-hunk-context=0", "--ignore-submodules=none"];
const DIFF_CONFIG = ["-c", "diff.suppressBlankEmpty=false", "-c", "diff.indentHeuristic=true", "-c", "core.quotePath=false"];

/** The files below the project root that differ between the trees of two commits: the net change, whatever the history between them. */
export async function changedFiles(repo: GitRepository, from: string, to: string): Promise<ChangedFile[]> {
  const [names, stats] = await Promise.all([
    git(repo, [...DIFF_CONFIG, "diff", ...PLAIN_DIFF, "-z", "--name-status", from, to, "--"]),
    git(repo, [...DIFF_CONFIG, "diff", ...PLAIN_DIFF, "-z", "--numstat", from, to, "--"]),
  ]);
  const binary = new Set<string>();
  for (const entry of stats.split("\0")) {
    const [added, deleted, ...path] = entry.split("\t");
    if (added === "-" && deleted === "-" && path.length > 0) binary.add(path.join("\t"));
  }
  const parts = names.split("\0");
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [code, path] = [parts[i]!, parts[i + 1]!];
    files.push({ path, status: code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified", binary: binary.has(path) });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The unified diff of one file between two commits, three lines of context,
 * from its first `@@` line on; empty when no line differs. The same trees give
 * the same text on every machine.
 */
export async function fileDiff(repo: GitRepository, from: string, to: string, path: string): Promise<string> {
  const out = await git(repo, [...DIFF_CONFIG, "diff", ...PLAIN_DIFF, "-U3", from, to, "--", path]);
  const at = out.search(/^@@ /m);
  return at < 0 ? "" : out.slice(at);
}

export interface RangeCommit {
  readonly id: string;
  /** The whole message. */
  readonly message: string;
}

/** Commits `to` has that `from` has not, newest first, at most `limit`; with `paths`, those that touched one of them. For hints and attribution only (GIT-02). */
export async function rangeCommits(repo: GitRepository, from: string, to: string, options: { readonly paths?: readonly string[]; readonly limit?: number } = {}): Promise<RangeCommit[]> {
  const out = await git(repo, ["log", "--no-show-signature", "--format=%H%x1f%B%x1e", `--max-count=${options.limit ?? 200}`, `${from}..${to}`, "--", ...(options.paths ?? [])]);
  return out.split("\x1e").flatMap((entry) => {
    const [id, message] = entry.replace(/^\n+/, "").split("\x1f");
    return id !== undefined && /^[0-9a-f]{40,64}$/.test(id) ? [{ id, message: (message ?? "").trim() }] : [];
  });
}

/** The newest commit in the range that changed the file, to name in a dispute; null when none did. Attribution only. */
export async function lastCommitTouching(repo: GitRepository, from: string, to: string, path: string): Promise<string | null> {
  return (await rangeCommits(repo, from, to, { paths: [path], limit: 1 }))[0]?.id ?? null;
}

/** The files below the project root one commit changed against its first parent. */
export async function commitFiles(repo: GitRepository, commit: string): Promise<string[]> {
  const out = await git(repo, ["show", "--no-show-signature", "--format=", "--name-only", "-z", "--no-renames", "--relative", "--diff-merges=first-parent", commit, "--"]);
  return out.split("\0").filter((p) => p !== "");
}

// ---------------------------------------------------------------------------
// Single commits, for `speckeeper session` (CAP-02). Still read-only.
// ---------------------------------------------------------------------------

export interface BranchCommit {
  readonly id: string;
  readonly subject: string;
  /** When it was written and when it was committed, in ISO form. They differ after a rebase or an amend. */
  readonly authored: string;
  readonly committed: string;
  /** The files below the project root it changed against its first parent. */
  readonly files: readonly string[];
}

const COMMIT_FORMAT = "--format=%x1e%H%x1f%aI%x1f%cI%x1f%s%x1f";
const NAMES = ["--no-show-signature", "-z", "--name-only", "--no-renames", "--relative", "--diff-merges=first-parent", COMMIT_FORMAT];

function parseCommits(out: string): BranchCommit[] {
  return out.split("\x1e").flatMap((entry) => {
    const [id, authored, committed, subject, files] = entry.split("\x1f");
    if (files === undefined) return [];
    return [{ id: id!, authored: authored!, committed: committed!, subject: subject!, files: files.split("\0").map((f, i) => (i === 1 ? f.replace(/^\n/, "") : f)).filter((f) => f !== "") }];
  });
}

/** The commits reachable from `to`, and with `from` not from that, newest first, each with its files. */
export async function branchCommits(repo: GitRepository, to: string, options: { readonly from?: string | undefined; readonly limit: number }): Promise<BranchCommit[]> {
  return parseCommits(await git(repo, ["log", ...NAMES, `--max-count=${options.limit}`, options.from === undefined ? to : `${options.from}..${to}`, "--"]));
}

/** One commit, by its full ID, as `branchCommits` gives it. */
export async function oneCommit(repo: GitRepository, id: string): Promise<BranchCommit> {
  return parseCommits(await git(repo, ["log", ...NAMES, "--max-count=1", id, "--"]))[0]!;
}

/** What one commit did to one file against its first parent, as `fileDiff` gives it. */
export async function commitDiff(repo: GitRepository, commit: string, path: string): Promise<string> {
  const out = await git(repo, [...DIFF_CONFIG, "show", "--no-show-signature", "--format=", ...PLAIN_DIFF, "-U3", "--diff-merges=first-parent", commit, "--", path]);
  const at = out.search(/^@@ /m);
  return at < 0 ? "" : out.slice(at);
}

// ---------------------------------------------------------------------------
// The working tree against a commit, for citations (CITE-02, CITE-04). Still read-only.
// ---------------------------------------------------------------------------

/**
 * The files below the project root that are added, changed or renamed in the
 * working tree since a commit, by the path they have now, and the untracked
 * ones Git does not ignore. Null stands for a repository without a commit:
 * every file is then new.
 */
export async function changedSince(repo: GitRepository, commit: string | null): Promise<string[]> {
  const [changed, untracked] = await Promise.all([
    commit === null ? git(repo, ["ls-files", "-z", "--cached"]) : git(repo, [...DIFF_CONFIG, "diff", ...PLAIN_DIFF, "-z", "--name-only", "--diff-filter=d", commit, "--"]),
    git(repo, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ]);
  return [...new Set([...changed.split("\0"), ...untracked.split("\0")])].filter((p) => p !== "").sort();
}

/** What became of one file between a commit and the working tree, as `fileDiff` gives it but without context lines. */
export async function workingTreeDiff(repo: GitRepository, commit: string, path: string): Promise<string> {
  const out = await git(repo, [...DIFF_CONFIG, "diff", ...PLAIN_DIFF, "-U0", commit, "--", path]);
  const at = out.search(/^@@ /m);
  return at < 0 ? "" : out.slice(at);
}
