/**
 * Tracking a project: putting its folder on the list the browser workspace
 * shows. The workspace, `speckeeper projects add` and the agent tool
 * `add_project` all decide here whether a folder can be tracked; the commands
 * that start a specification (`init`, `document`, `describe`, `copy`) only
 * note the project they worked on.
 */
import { accessSync, constants, existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { openRepository } from "../git/index.ts";
import { ConfigError, DEFAULT_SPEC_ROOT, findConfiguredRoot } from "../project/index.ts";
import { initProject } from "../project/init.ts";
import { RegistryError, openRegistry, registryDir } from "../server/registry.ts";
import type { Registry, RegistryEntry } from "../server/registry.ts";
import type { InspectProjectResponse } from "../server/shared/model.ts";
import { isFolder, readTracked, realPath } from "./index.ts";

/** `~/code/game/`, `"/Users/me/My Game"` and `file:///Users/me/game` as paths. */
export function cleanPath(typed: string): string {
  let path = typed.trim();
  if (path.length >= 2 && ((path.startsWith('"') && path.endsWith('"')) || (path.startsWith("'") && path.endsWith("'")))) path = path.slice(1, -1);
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      // Left as typed, and reported as not absolute.
    }
  }
  if (path === "~") path = homedir();
  else if (path.startsWith("~/")) path = join(homedir(), path.slice(2));
  return path;
}

function countMarkdown(dir: string, limit = 5000): number {
  let n = 0;
  const walk = (at: string): void => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (n >= limit) return;
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".")) walk(join(at, entry.name));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) n += 1;
    }
  };
  walk(dir);
  return n;
}

const inside = (parent: string, child: string): boolean => child !== parent && child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/**
 * Looks at a folder someone wants tracked and says whether it can be, and
 * what setting it up would write. Reads directory entries and project.toml;
 * writes nothing.
 *
 * A folder inside a tracked project is refused unless it is a project of its
 * own: a Git repository of its own, or one with its own project.toml. Its
 * files already belong to the project around it, and two projects writing
 * specs for the same files would contradict each other.
 */
export async function inspectFolder(registry: Registry, typed: string): Promise<InspectProjectResponse> {
  const cleaned = cleanPath(typed);
  const blank = { git: false, configured: false, specRoot: DEFAULT_SPEC_ROOT, specFiles: 0, wouldWrite: [], claudeCode: null, repository: null, notes: [] };
  const refuse = (path: string, code: NonNullable<InspectProjectResponse["problem"]>["code"], message: string, more: { projectId?: string; suggestion?: string } = {}): InspectProjectResponse => ({
    ...blank,
    ok: false,
    path,
    name: basename(path) || path,
    problem: { code, message, projectId: more.projectId ?? null, suggestion: more.suggestion ?? null },
  });
  if (!isAbsolute(cleaned)) return refuse(cleaned, "not-absolute", "Give the folder's full path, starting with / or ~/. A page in a browser cannot see where a folder is, so the path is needed whole.");

  let path: string;
  try {
    path = realpathSync(resolve(cleaned));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return refuse(resolve(cleaned), "not-found", "There is no such folder.");
    return refuse(resolve(cleaned), "unreadable", `The folder cannot be read: ${(e as Error).message}`);
  }
  if (!isFolder(path)) return refuse(path, "not-a-directory", "That is a file, not a folder. Give the folder that holds the project.");
  let home: string | null = null;
  try {
    home = realpathSync(homedir());
  } catch {
    // No home folder to compare with.
  }
  if (path === resolve(path, "/") || path === home) return refuse(path, "too-broad", "That is not a project: it holds everything else. Choose the folder of one project inside it.");
  try {
    readdirSync(path);
    accessSync(path, constants.R_OK | constants.W_OK);
  } catch (e) {
    return refuse(path, "unreadable", `The folder cannot be read or written by this user: ${(e as Error).message}. Tracking a project writes .speckeeper/ and its spec folder there.`);
  }

  const entries = registry.list();
  const tracked = entries.find((p) => p.path === path);
  if (tracked) return refuse(path, "already-tracked", `This folder is already tracked as ${tracked.name}.`, { projectId: tracked.id });

  const configuredRoot = findConfiguredRoot(path);
  if (configuredRoot !== null && configuredRoot !== path) {
    return refuse(path, "inside-project", `This folder is part of the SpecKeeper project at ${configuredRoot}, which has the project.toml. Track that folder, and choose this one when documenting.`, { suggestion: configuredRoot });
  }
  const own = configuredRoot === path || existsSync(join(path, ".git"));
  const around = entries.find((p) => inside(p.path, path));
  if (around && !own) {
    return refuse(path, "inside-project", `This folder is inside ${around.name} (${around.path}), which is already tracked, and is not a repository of its own. Open that project and choose this folder when documenting.`, { projectId: around.id, suggestion: around.path });
  }

  const notes: string[] = [];
  let git = false;
  try {
    git = (await openRepository(path)) !== null;
  } catch (e) {
    notes.push(`Git could not read this folder's repository, so it is treated as a folder without Git: ${(e as Error).message}`);
  }
  let init;
  try {
    init = await initProject(path, { dryRun: true });
  } catch (e) {
    if (e instanceof ConfigError) return { ...refuse(path, "invalid-config", `Its .speckeeper/project.toml cannot be used: ${e.message}. Correct the file, then add the folder.`), git, configured: true };
    return { ...refuse(path, "unreadable", `The folder cannot be set up: ${(e as Error).message}`), git };
  }
  notes.push(...init.warnings);
  if (around) notes.push(`It is inside ${around.name}, which is tracked too. It is a repository of its own, so the two are kept apart.`);
  for (const p of entries.filter((p) => inside(path, p.path))) notes.push(`${p.name} (${p.path}), which is already tracked, is inside this folder. Both stay tracked, each with its own specs.`);
  return {
    ok: true,
    path,
    name: basename(path),
    problem: null,
    git,
    configured: !init.created,
    specRoot: init.specRoot,
    specFiles: countMarkdown(join(path, init.specRoot)),
    wouldWrite: [...init.filesWritten],
    claudeCode: null,
    repository: null,
    notes,
  };
}

/** A folder that cannot be tracked, with the reason in the message. */
export class CannotTrackError extends Error {}

export interface TrackResult {
  readonly entry: RegistryEntry;
  /** False when the folder was on the list already. */
  readonly added: boolean;
}

/**
 * The registry, to add to. `openRegistry` moves a damaged file aside, which
 * only the workspace may do, because it tells the person: here it is an error
 * and the file stays as it is.
 */
function registryToAddTo(): Registry {
  const { problem } = readTracked();
  if (problem !== null) throw new RegistryError(problem);
  return openRegistry(registryDir());
}

/** Puts the folder of a project a command works on on the list. Throws `RegistryError` when the list cannot be read or written. */
export function noteProject(projectRoot: string): TrackResult {
  const registry = registryToAddTo();
  const path = realPath(projectRoot);
  const existing = registry.byPath(path);
  return existing === null ? { entry: registry.add(path), added: true } : { entry: existing, added: false };
}

/** Sets a folder up as `speckeeper init` does and tracks it: what adding it in the workspace does. Done again, it only adds what is missing. */
export async function trackFolder(folder: string): Promise<TrackResult & { readonly created: boolean; readonly filesWritten: readonly string[]; readonly warnings: readonly string[] }> {
  const registry = registryToAddTo();
  const found = await inspectFolder(registry, folder);
  if (!found.ok && found.problem?.code !== "already-tracked") throw new CannotTrackError(`${found.path} cannot be tracked. ${found.problem?.message ?? ""}`.trim());
  // Set up first: a folder that cannot be set up is not tracked.
  const { created, filesWritten, warnings } = await initProject(found.path);
  return { ...noteProject(found.path), created, filesWritten, warnings };
}
