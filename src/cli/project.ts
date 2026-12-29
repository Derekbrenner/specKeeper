import { loadProject } from "../project/index.ts";
import type { Project } from "../project/index.ts";

export { DEFAULT_SPEC_ROOT } from "../project/index.ts";

/**
 * Where the project and its specs are. Every command gets its locations from
 * this one function: the nearest `.speckeeper/project.toml` at or above
 * `cwd`, or `cwd` with `specs/` when there is none.
 */
export async function resolveProject(cwd: string): Promise<Project> {
  return loadProject(cwd);
}
