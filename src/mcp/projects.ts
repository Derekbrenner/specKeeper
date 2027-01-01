/**
 * Which project a tool call acts on. Every call says so itself, or means the
 * default; the server keeps no "current project", because a request stands
 * alone in the protocol and a hidden one would send writes to the wrong place.
 *
 * Only the default project and the tracked ones can be chosen. A path
 * is compared with that list and never opened when it is not on it.
 */
import { isAbsolute } from "node:path";
import { ProjectUnavailable, knownProjects, openKnown, realPath } from "../projects/index.ts";
import type { KnownProject, KnownProjects, Launch } from "../projects/index.ts";
import type { Project } from "../project/index.ts";
import { ToolError } from "./errors.ts";
import type { JsonObject } from "./protocol.ts";

/** An error lists at most this many projects. */
const MAX_CANDIDATES = 20;

const candidate = (p: KnownProject): JsonObject => ({ id: p.id, name: p.name, path: p.path });

function choices(projects: readonly KnownProject[]): { text: string; detail: JsonObject } {
  const shown = projects.slice(0, MAX_CANDIDATES);
  const more = projects.length - shown.length;
  const text = shown.map((p) => `${p.name} (${p.id === null ? "" : `id ${p.id}, `}${p.path})`).join("; ") + (more > 0 ? `; and ${more} more, see list_projects` : "");
  return { text, detail: { projects: shown.map(candidate) } };
}

const available = (known: KnownProjects): { text: string; detail: JsonObject } => {
  const { text, detail } = choices(known.projects);
  const list = known.projects.length > 0 ? `Projects to choose from: ${text}.` : "No project is tracked yet; add_project adds one, and so does the user in the workspace, `speckeeper serve`.";
  return { text: known.problem === null ? list : `${known.projects.length > 0 ? `${list} ` : ""}Note that ${known.problem}.`, detail };
};

/** The project a call means. Throws a `ToolError` that lists the candidates when that is not exactly one. */
export function selectProject(given: string | undefined, launch: Launch): KnownProject {
  const known = knownProjects(launch);
  if (given === undefined) {
    if (known.default !== null) return known.default;
    const { text, detail } = available(known);
    throw new ToolError("not-a-project", `there is no default project: this server was started outside any project${launch.cwd === undefined ? "" : ` (in ${launch.cwd})`}. Pass project to say which one is meant. ${text} For a folder that is not set up, call add_project with its path, or run \`speckeeper init\` there.`, detail);
  }
  if (isAbsolute(given)) {
    const path = realPath(given);
    const found = known.projects.find((p) => p.path === path);
    if (found) return found;
    const { text, detail } = available(known);
    throw new ToolError("refused", `${JSON.stringify(given)} is not the folder of a tracked project, and only tracked projects and the default can be used. Call add_project with it when the user wants to work on that folder. ${text}`, detail);
  }
  const matches = known.projects.filter((p) => p.id === given || p.name === given);
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    const { text, detail } = choices(matches);
    throw new ToolError("invalid-input", `${matches.length} projects are called ${JSON.stringify(given)}. Pass the id or the path of the one meant: ${text}`, detail);
  }
  const { text, detail } = available(known);
  throw new ToolError("not-found", `no project has the id or name ${JSON.stringify(given)}. ${text}`, detail);
}

/** Reads the chosen project's settings, from its own folder and no other. */
export async function openSelected(selected: KnownProject): Promise<Project> {
  try {
    return await openKnown(selected);
  } catch (e) {
    if (e instanceof ProjectUnavailable) throw new ToolError(e.state === "missing" ? "not-found" : "not-a-project", e.message);
    throw e;
  }
}

/** How every result names the project it acted on. */
export const named = (p: KnownProject): JsonObject => ({ ...candidate(p), default: p.isDefault });
