/**
 * The tracked projects as `speckeeper mcp` and `speckeeper projects` see
 * them: read from the registry the browser workspace keeps
 * (server/registry.ts), never changed. Tracking a project stays a person's
 * act in the workspace.
 *
 * The registry's own `openRegistry` is not used to read it, because it moves
 * a damaged file aside. That is right for the workspace, which tells the
 * person; done by an agent's lookup it would empty the person's list without
 * a word. Here a damaged file is reported and left where it is.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { loadSpecSet } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import { DEFAULT_SPEC_ROOT, findConfiguredRoot, loadProject } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { buildRequirements, citedPaths, readWorkingTree } from "../requirements/index.ts";
import { addressedRules } from "../review/model.ts";
import { PROJECT_ID_PATTERN, REGISTRY_FILE, REGISTRY_SCHEMA, registryDir } from "../server/registry.ts";
import type { RegistryEntry } from "../server/registry.ts";

const EntrySchema: z.ZodType<RegistryEntry> = z.strictObject({
  id: z.string().regex(PROJECT_ID_PATTERN),
  path: z.string().refine((p) => isAbsolute(p)),
  name: z.string().min(1).max(200),
  addedAt: z.iso.datetime(),
  lastOpenedAt: z.iso.datetime().nullable(),
});
const FileSchema = z.strictObject({ schema: z.literal(REGISTRY_SCHEMA), projects: z.array(EntrySchema) });

export interface TrackedProjects {
  readonly entries: readonly RegistryEntry[];
  /** Why the list could not be read; null when it was, or when there is none yet. */
  readonly problem: string | null;
}

/** Reads the registry. Never throws and never writes. */
export function readTracked(): TrackedProjects {
  let file: string;
  let text: string;
  try {
    file = join(registryDir(), REGISTRY_FILE);
  } catch (e) {
    return { entries: [], problem: (e as Error).message };
  }
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { entries: [], problem: null };
    return { entries: [], problem: `the list of tracked projects at ${file} cannot be read: ${(e as Error).message}` };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const schema = (json as { schema?: unknown } | null | undefined)?.schema;
  if (typeof schema === "number" && schema > REGISTRY_SCHEMA) {
    return { entries: [], problem: `the list of tracked projects at ${file} was written by a newer SpecKeeper (schema ${schema}); update this one` };
  }
  const parsed = FileSchema.safeParse(json);
  if (!parsed.success) return { entries: [], problem: `the list of tracked projects at ${file} is damaged; it was left as it is for the user to repair` };
  // As the workspace reads it: the first of two entries with one ID or one folder stands.
  const ids = new Set<string>();
  const paths = new Set<string>();
  const entries = parsed.data.projects.filter((p) => {
    if (ids.has(p.id) || paths.has(p.path)) return false;
    ids.add(p.id);
    paths.add(p.path);
    return true;
  });
  return { entries, problem: null };
}

/** What decides the default project: a folder named at launch, or else the folder the process runs in. */
export interface Launch {
  readonly projectDir?: string | undefined;
  readonly cwd?: string | undefined;
  /** Serve the default project and no other: the registry of tracked projects is not read at all. */
  readonly only?: boolean | undefined;
}

/** A project that may be worked with: a tracked one, or the default. */
export interface KnownProject {
  /** The registry's ID; null for a default project that is not tracked. */
  readonly id: string | null;
  readonly name: string;
  /** Absolute, with links resolved. */
  readonly path: string;
  readonly isDefault: boolean;
}

export interface KnownProjects {
  /** The default first when it is not tracked, then the tracked ones in the registry's order. */
  readonly projects: readonly KnownProject[];
  readonly default: KnownProject | null;
  readonly problem: string | null;
}

export function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A path with links resolved, or only normalized when nothing is there. */
export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * The default project's folder. One named at launch counts even when it is
 * not set up. The working directory counts when it is in a project, or holds
 * a `specs/` folder: what `speckeeper serve` takes for a project as well.
 */
function defaultRoot(launch: Launch): string | null {
  if (launch.projectDir !== undefined) return realPath(findConfiguredRoot(launch.projectDir) ?? launch.projectDir);
  if (launch.cwd === undefined) return null;
  const root = findConfiguredRoot(launch.cwd) ?? (isFolder(join(launch.cwd, DEFAULT_SPEC_ROOT)) ? launch.cwd : null);
  return root === null ? null : realPath(root);
}

/** Every project that may be worked with. Read again on each call, so what the person tracks meanwhile counts. */
export function knownProjects(launch: Launch): KnownProjects {
  const { entries, problem } = launch.only ? { entries: [], problem: null } : readTracked();
  const root = defaultRoot(launch);
  const projects: KnownProject[] = entries.map((e) => ({ id: e.id, name: e.name, path: e.path, isDefault: e.path === root }));
  if (root !== null && !projects.some((p) => p.isDefault)) projects.unshift({ id: null, name: basename(root) || root, path: root, isDefault: true });
  return { projects, default: projects.find((p) => p.isDefault) ?? null, problem };
}

/**
 * - `ok`: the folder is there and set up.
 * - `not-set-up`: there, without a project.toml of its own. It can be read, not written.
 * - `missing`: moved, renamed or deleted.
 * - `unreadable`: something in it, such as project.toml, cannot be used.
 */
export type ProjectState = "ok" | "not-set-up" | "missing" | "unreadable";

export class ProjectUnavailable extends Error {
  readonly state: ProjectState;
  constructor(state: ProjectState, message: string) {
    super(message);
    this.state = state;
  }
}

/** Opens exactly this folder. A project found further up is not the one that was chosen, and is refused. */
export async function openKnown(known: Pick<KnownProject, "name" | "path">): Promise<Project> {
  if (!isFolder(known.path)) throw new ProjectUnavailable("missing", `the folder of ${known.name}, ${known.path}, is not there any more: it was moved, renamed or deleted`);
  const root = findConfiguredRoot(known.path);
  if (root !== null && root !== known.path) {
    throw new ProjectUnavailable("not-set-up", `${known.path} has no project.toml of its own; it lies inside the project at ${root}, which is another one. Ask the user to run \`speckeeper init\` or to correct the list of projects`);
  }
  return loadProject(known.path);
}

export interface ProjectOverview extends KnownProject {
  readonly state: ProjectState;
  /** Why the state is not `ok`; null when it is. */
  readonly problem: string | null;
  /** The ID in project.toml; null when there is none. */
  readonly configId: string | null;
  /** Null when the project cannot be read. */
  readonly totals: {
    readonly documents: number;
    readonly rules: number;
    readonly byLabel: Readonly<Record<string, number>>;
    readonly byStatus: Readonly<Record<string, number>>;
    /** Disputes that wait for a decision. Known regressions are not among them. */
    readonly openDisputes: number;
  } | null;
}

/**
 * One project in brief. Reads its specs and evidence; `check` also compares
 * every citation with the working tree, without which nothing is `stale`.
 * Never throws: what cannot be read is said.
 */
export async function projectOverview(known: KnownProject, options: { readonly check?: boolean } = {}): Promise<ProjectOverview> {
  try {
    const project = await openKnown(known);
    const [set, evidence] = await Promise.all([loadSpecSet(project), loadEvidence(project.projectRoot)]);
    const readSource = options.check === true ? await readWorkingTree(project, citedPaths(evidence)) : null;
    const { counts } = buildRequirements({ projectId: project.id, exclude: project.exclude, set, evidence, readSource });
    const openDisputes = addressedRules(set, evidence).filter((r) => r.rule.label === "disputed" && r.entry?.dispute?.status !== "regression").length;
    return {
      ...known,
      state: project.configured ? "ok" : "not-set-up",
      problem: project.configured ? null : "There is no .speckeeper/project.toml. The project can be read, not written, until the user runs `speckeeper init` in it.",
      configId: project.id,
      totals: { documents: set.documents.length, rules: counts.total, byLabel: counts.label, byStatus: counts.status, openDisputes },
    };
  } catch (e) {
    return { ...known, state: e instanceof ProjectUnavailable ? e.state : "unreadable", problem: e instanceof Error ? e.message : String(e), configId: null, totals: null };
  }
}

/** Overviews of several projects, a few at a time. */
export async function projectOverviews(projects: readonly KnownProject[], options: { readonly check?: boolean } = {}): Promise<ProjectOverview[]> {
  const out: ProjectOverview[] = [];
  for (let i = 0; i < projects.length; i += 4) out.push(...(await Promise.all(projects.slice(i, i + 4).map((p) => projectOverview(p, options)))));
  return out;
}
