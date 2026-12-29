/**
 * The separate worktree an audit works in (UPKEEP-03): a new folder in the
 * system's temporary directory, readable by this person only, with HEAD
 * detached at a commit of the followed branch.
 *
 * It is written down in upkeep's own store before it exists, and struck out
 * after it is gone. So a folder found written down while no run holds
 * upkeep's lock is one a killed run left, and that note is the only thing
 * that makes a worktree upkeep's to delete: worktrees are never judged by
 * their name or place alone.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { SpecLocation } from "../documents/index.ts";
import { openRepository } from "../git/index.ts";
import type { GitRepository } from "../git/index.ts";
import { addWorktree, forgetWorktree, listWorktrees } from "../git/upkeep.ts";
import type { UpkeepGit } from "../git/upkeep.ts";
import { CONFIG_PATH, loadProject } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { RUNS_DIR, RunRecordSchema } from "../runs/index.ts";
import { saveRecord } from "../runs/store.ts";
import type { UpkeepStore } from "./store.ts";

const FOLDER = "speckeeper-upkeep-";
const TREE = "tree";

/**
 * Copies the run records made in the worktree to the project, where `runs`,
 * the workspace and the spend of a day look for them (REV-07). Those there
 * already stay. A run that was killed is copied as it is and reads as
 * interrupted.
 */
export function bringRunsHome(worktreeRoot: string, project: SpecLocation): void {
  const from = join(worktreeRoot, RUNS_DIR);
  if (!existsSync(from)) return;
  for (const name of readdirSync(from).filter((n) => n.endsWith(".json")).sort()) {
    if (existsSync(join(project.projectRoot, RUNS_DIR, name))) continue;
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(join(from, name), "utf8"));
    } catch {
      continue;
    }
    const record = RunRecordSchema.safeParse(value);
    if (record.success && `${record.data.id}.json` === name) saveRecord(project, record.data);
  }
}

async function remove(git: UpkeepGit, store: UpkeepStore, path: string): Promise<void> {
  if (basename(path) !== TREE || !basename(dirname(path)).startsWith(FOLDER)) throw new Error(`${path} is not a folder upkeep made; it was left alone`);
  rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  if (existsSync(dirname(path))) rmdirSync(dirname(path));
  if ((await listWorktrees(git)).some((w) => w.path === path)) await forgetWorktree(git, path);
  store.noteWorktree(null);
}

/** Removes what a killed run left, after saving its run records. Call it while holding upkeep's lock. */
export async function removeLeftover(git: UpkeepGit, store: UpkeepStore, project: SpecLocation): Promise<void> {
  const path = store.worktree();
  if (path === null) return;
  bringRunsHome(join(path, git.repo.prefix), project);
  await remove(git, store, path);
}

export interface UpkeepWorktree {
  /** The project as the followed branch has it. */
  readonly project: () => Promise<Project>;
  readonly repo: GitRepository;
  readonly remove: () => Promise<void>;
}

export async function makeWorktree(git: UpkeepGit, store: UpkeepStore, project: SpecLocation, commit: string, signal: AbortSignal | undefined): Promise<UpkeepWorktree> {
  const path = join(realpathSync(mkdtempSync(join(tmpdir(), FOLDER))), TREE);
  store.noteWorktree(path);
  const root = join(path, git.repo.prefix).replace(/[/\\]$/, "");
  try {
    await addWorktree(git, path, commit, "speckeeper upkeep is at work here and removes it afterwards", signal);
    const repo = await openRepository(root);
    if (repo === null) throw new Error("the worktree upkeep made cannot be read");
    return {
      repo,
      project: async () => {
        const found = await loadProject(root);
        if (!found.configured || found.projectRoot !== root) throw new Error(`the followed branch has no ${CONFIG_PATH}`);
        return found;
      },
      remove: async () => {
        // The records matter more than a tidy exit, so they go first; the folder goes in any case.
        try {
          bringRunsHome(root, project);
        } finally {
          await remove(git, store, path);
        }
      },
    };
  } catch (e) {
    await remove(git, store, path);
    throw e;
  }
}
