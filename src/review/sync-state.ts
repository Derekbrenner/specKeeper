/**
 * What only `sync` knows about a project, kept in `.speckeeper/local/sync.json`
 * (GIT-07, PRV-04): per branch, the last synced commit and the changed code no
 * document covers. Local and never committed: a clone starts with a baseline.
 *
 * `sync` writes it, inside its run and so under the project's lock. `status`
 * and the workspace read it through `loadSyncState`.
 */
import { join } from "node:path";
import { z } from "zod";
import { loadSpecSet } from "../documents/index.ts";
import type { SpecLocation, SpecSet } from "../documents/index.ts";
import { countCommits, currentBranch, headCommit, isAncestor, openRepository, resolveCommit, UNKNOWN_REVISION } from "../git/index.ts";
import type { GitRepository } from "../git/index.ts";
import { LOCAL_DIR, matchesAnyGlob } from "../project/index.ts";
import { readIfExists, replaceFile } from "../write/index.ts";

export const SYNC_STATE_PATH = `${LOCAL_DIR}/sync.json`;
/** The name a detached HEAD is kept under. No branch can have it. */
export const DETACHED_BRANCH = "(detached)";

const BranchStateSchema = z.object({
  /** The last synced commit (GIT-07). */
  commit: z.string().regex(/^[0-9a-f]{40,64}$/),
  time: z.string().nullable(),
  /** Changed code no document covered when sync last looked, sorted (GIT-03). */
  uncovered: z.array(z.string()).default([]),
});
const SyncFileSchema = z.object({ schema: z.literal(1), branches: z.record(z.string(), BranchStateSchema) });
export type BranchSyncState = z.infer<typeof BranchStateSchema>;
export type SyncFile = z.infer<typeof SyncFileSchema>;

/** The file as it is; without one, no branch has been synced. Throws when it cannot be read as this version writes it. */
export function readSyncFile(location: SpecLocation): SyncFile {
  const bytes = readIfExists(join(location.projectRoot, SYNC_STATE_PATH));
  if (bytes === null) return { schema: 1, branches: {} };
  try {
    return SyncFileSchema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch {
    throw new Error(`${SYNC_STATE_PATH} cannot be read; delete it and run \`speckeeper sync --baseline\``);
  }
}

/** Records one branch's state and leaves the others. Call it while holding the project's lock. */
export function writeBranchState(location: SpecLocation, branch: string, state: BranchSyncState): void {
  const path = join(location.projectRoot, SYNC_STATE_PATH);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const base = readIfExists(path);
    let file: SyncFile = { schema: 1, branches: {} };
    try {
      if (base !== null) file = SyncFileSchema.parse(JSON.parse(Buffer.from(base).toString("utf8")));
    } catch {
      // Unreadable: what it held is lost either way, and this branch's state is known.
    }
    const branches = Object.fromEntries(Object.entries({ ...file.branches, [branch]: BranchStateSchema.parse(state) }).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    const next = Buffer.from(JSON.stringify({ schema: 1, branches }, null, 2) + "\n", "utf8");
    if (replaceFile(location, SYNC_STATE_PATH, "state", base, next) === "written") return;
  }
  throw new Error(`${SYNC_STATE_PATH} kept changing while it was being written`);
}

/**
 * Where the next sync of a branch starts.
 * - `own`: the branch's checkpoint, an ancestor of HEAD or HEAD itself.
 * - `inherited`: the branch has none, as a branch just cut from a synced one;
 *   `commit` is the nearest checkpoint of another branch that is an ancestor of HEAD.
 * - `gap`: the branch's checkpoint is not an ancestor of HEAD, or is gone, as after a force-push or a rebase (GIT-07).
 * - `none`: nothing to start from: the next sync records a baseline (GIT-01).
 */
export type SyncStart =
  | { readonly kind: "own"; readonly commit: string }
  | { readonly kind: "inherited"; readonly commit: string; readonly from: string }
  | { readonly kind: "gap"; readonly commit: string }
  | { readonly kind: "none" };

export async function syncStart(repo: GitRepository, file: SyncFile, branch: string, head: string): Promise<SyncStart> {
  const reachable = async (commit: string): Promise<boolean> => (await resolveCommit(repo, commit)) !== null && (await isAncestor(repo, commit, head));
  const own = file.branches[branch];
  if (own) return (await reachable(own.commit)) ? { kind: "own", commit: own.commit } : { kind: "gap", commit: own.commit };
  let nearest: { commit: string; from: string; ahead: number } | null = null;
  for (const [name, state] of Object.entries(file.branches)) {
    if (name === DETACHED_BRANCH || !(await reachable(state.commit))) continue;
    const ahead = await countCommits(repo, state.commit, head);
    if (nearest === null || ahead < nearest.ahead) nearest = { commit: state.commit, from: name, ahead };
  }
  return nearest === null ? { kind: "none" } : { kind: "inherited", commit: nearest.commit, from: nearest.from };
}

export interface SyncState {
  /** Changed code no document covers (GIT-03). Null until sync has looked. */
  readonly uncoveredPaths: readonly string[] | null;
  /** The commit the next sync of the checked-out branch starts from (GIT-07). Null when sync has never run here. */
  readonly lastSyncedCommit: string | null;
}

const NEVER: SyncState = { uncoveredPaths: null, lastSyncedCommit: null };

/**
 * The sync state of the checked-out branch, for `status` and the inbox. Only
 * reads. Paths a document has come to cover since sync looked are left out, so
 * `speckeeper document` shortens the list without another sync. A checkpoint
 * that is no longer an ancestor of HEAD is still reported: `sync` names the gap.
 */
export async function loadSyncState(location: SpecLocation, set?: SpecSet): Promise<SyncState> {
  let file: SyncFile;
  try {
    file = readSyncFile(location);
  } catch {
    return NEVER;
  }
  if (Object.keys(file.branches).length === 0) return NEVER;
  const repo = await openRepository(location.projectRoot);
  const head = await headCommit(repo);
  if (repo === null || head === UNKNOWN_REVISION) return NEVER;
  const branch = (await currentBranch(repo)) ?? DETACHED_BRANCH;
  const start = await syncStart(repo, file, branch, head);
  if (start.kind === "none") return NEVER;
  const recorded = file.branches[start.kind === "inherited" ? start.from : branch]?.uncovered ?? [];
  const documents = (set ?? (await loadSpecSet(location))).documents;
  const covered = (path: string): boolean => documents.some((d) => matchesAnyGlob(d.meta?.paths ?? [], path));
  return { uncoveredPaths: recorded.filter((p) => !covered(p)), lastSyncedCommit: start.commit };
}
