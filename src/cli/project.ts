import { loadProject } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import type { TrackResult } from "../projects/track.ts";
import type { CliIo } from "./io.ts";

export { DEFAULT_SPEC_ROOT } from "../project/index.ts";

/**
 * Where the project and its specs are. Every command gets its locations from
 * this one function: the nearest `.speckeeper/project.toml` at or above
 * `cwd`, or `cwd` with `specs/` when there is none.
 */
export async function resolveProject(cwd: string): Promise<Project> {
  return loadProject(cwd);
}

/**
 * Puts the project a command works on on the workspace's list (UI-20). The
 * command goes on when that fails: the list is a convenience, the
 * specification is the work. Null when nothing was tracked.
 */
export function track(io: CliIo, projectRoot: string): TrackResult | null {
  try {
    return io.track?.(projectRoot) ?? null;
  } catch (e) {
    io.stderr(`speckeeper: the project was not added to the workspace's list: ${e instanceof Error ? e.message : String(e)}\n`);
    return null;
  }
}

/** What is said when a project is new on the list; null when there is nothing new to say. */
export const trackedLine = (tracked: TrackResult | null): string | null => (tracked?.added ? `Added to the workspace's projects as ${tracked.entry.name}.` : null);
