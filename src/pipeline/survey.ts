/**
 * The survey of `speckeeper document` (NEW-02, PRV-01): which files under the
 * given paths may be looked at. Lists names only; no file is opened here.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { matchedByIgnore, openRepository, trackedPaths } from "../git/index.ts";
import { STATE_DIR, isExcluded, relativePathProblem } from "../project/index.ts";

export interface SurveyProject {
  readonly projectRoot: string;
  readonly specRoot: string;
  readonly exclude: readonly string[];
}

export interface Survey {
  /** The paths asked for, relative to the project root; `.` is the whole project. */
  readonly roots: readonly string[];
  /** False in a folder without Git: every file below the roots was listed instead of the tracked ones. */
  readonly tracked: boolean;
  /** Files that may be read, sorted. */
  readonly files: readonly string[];
  /**
   * Files left out before anything was read, by reason. `notSource` are dot
   * files, files in dot directories, lock files and generated bundles, which
   * hold no behavior to describe; naming such a file as a path includes it.
   * Specs and the tool's own state are not counted.
   */
  readonly leftOut: { readonly excluded: number; readonly ignored: number; readonly notSource: number };
  /** Roots under which nothing was found. */
  readonly empty: readonly string[];
}

/** `src/combat/` and `./src/combat` as `src/combat`; nothing, or the root, as `.`. */
export function normalizeRoot(path: string): string {
  const parts = path.split("/").filter((s) => s !== "" && s !== ".");
  return parts.length === 0 ? "." : parts.join("/");
}

const below = (root: string, file: string): boolean => root === "." || file === root || file.startsWith(`${root}/`);

const NOT_SOURCE = /(?:^|\/)\.[^/]|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|[^/]+\.lock)$|\.min\.[^./]+$|\.map$/;

/** False for dot files, files in dot directories, lock files and generated bundles, which hold no behavior to describe. */
export const isSourcePath = (path: string): boolean => !NOT_SOURCE.test(path);

/** Directories never walked in a folder without Git, where nothing says what is ignored. */
const NEVER_WALKED = new Set([".git", "node_modules"]);

async function walk(projectRoot: string, root: string, out: Set<string>): Promise<void> {
  const visit = async (relative: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(join(projectRoot, relative), { withFileTypes: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // A file named as a root, or one that went away.
      if (code === "ENOTDIR") out.add(relative);
      else if (code !== "ENOENT") throw e;
      return;
    }
    for (const entry of entries) {
      const path = relative === "." ? entry.name : `${relative}/${entry.name}`;
      // Links are not followed and not read (PRV-03).
      if (entry.isDirectory()) {
        if (!NEVER_WALKED.has(entry.name)) await visit(path);
      } else if (entry.isFile()) out.add(path);
    }
  };
  await visit(root);
}

/**
 * Lists the files under `roots` that may be read: tracked by Git, not matched
 * by .gitignore, not excluded by the project and not plainly something other
 * than source. The spec root and `.speckeeper/` are never source. Without a repository the folder is walked
 * instead, which leaves the exclusions as the only filter.
 */
export async function surveyFiles(project: SurveyProject, roots: readonly string[]): Promise<Survey> {
  const wanted = [...new Set((roots.length === 0 ? ["."] : roots).map(normalizeRoot))];
  for (const root of wanted) {
    const problem = root === "." ? null : relativePathProblem(root);
    if (problem !== null) throw new Error(`${JSON.stringify(root)} ${problem}`);
  }
  const repository = await openRepository(project.projectRoot);
  const listed = new Set<string>();
  if (repository) for (const path of await trackedPaths(repository, wanted)) listed.add(path);
  else for (const root of wanted) await walk(project.projectRoot, root, listed);

  const own = (path: string): boolean => below(project.specRoot, path) || below(STATE_DIR, path);
  const candidates = [...listed].filter((p) => relativePathProblem(p) === null && !own(p)).sort();
  const allowed = candidates.filter((p) => !isExcluded(project, p));
  const ignored = repository ? await matchedByIgnore(repository, allowed) : new Set<string>();
  const readable = allowed.filter((p) => !ignored.has(p));
  const files = readable.filter((p) => wanted.includes(p) || !NOT_SOURCE.test(p));
  return {
    roots: wanted,
    tracked: repository !== null,
    files,
    leftOut: { excluded: candidates.length - allowed.length, ignored: ignored.size, notSource: readable.length - files.length },
    empty: wanted.filter((root) => !files.some((f) => below(root, f))),
  };
}

