/**
 * The projects this server serves: the folders in the registry
 * (registry.ts), and nothing else. A request names a project by its ID; the
 * folder comes from the registry, never from the request, so no route can be
 * pointed at a folder that was not added here by the person.
 *
 * `ProjectHost` opens a project's `Workspace` when it is first asked for and
 * keeps it, with the event streams of the pages that have it open. A folder
 * that has gone is reported as missing, not opened.
 *
 * Adding a folder is `speckeeper init` in it, then an entry in the registry.
 * With it, when the page asked, goes connecting Claude Code (src/connect).
 * Removing one deletes the entry and touches nothing in the folder.
 */
import { execFile } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { accessSync, constants, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import type { ClaudeConnector, Connection } from "../connect/index.ts";
import { openRepository } from "../git/index.ts";
import { CONFIG_PATH, ConfigError, DEFAULT_SPEC_ROOT, findConfiguredRoot, loadProject } from "../project/index.ts";
import { initProject } from "../project/init.ts";
import { listRuns } from "../runs/index.ts";
import type { RunWatch } from "../runs/index.ts";
import { LockHeldError } from "../write/index.ts";
import { HttpError, mutation, read, scoped } from "./app.ts";
import { inboxItems } from "./inbox.ts";
import { PROJECT_ID_PATTERN, RegistryError } from "./registry.ts";
import type { Registry, RegistryEntry } from "./registry.ts";
import { API } from "./shared/api.ts";
import {
  AddProjectRequestSchema,
  AddProjectResponseSchema,
  ChooseFolderResponseSchema,
  InspectProjectResponseSchema,
  OpenTerminalRequestSchema,
  OpenTerminalResponseSchema,
  ProjectListResponseSchema,
  ProjectPathRequestSchema,
  RemoveProjectRequestSchema,
  RemoveProjectResponseSchema,
} from "./shared/model.ts";
import type { AddProjectResponse, ClaudeCode, ChooseFolderResponse, InspectProjectResponse, ServerEvent, TrackedProject } from "./shared/model.ts";
import { openWorkspace } from "./workspace.ts";
import type { Workspace } from "./workspace.ts";

/** A tracked project while the server has it open. */
export interface OpenProject {
  readonly entry: RegistryEntry;
  readonly workspace: Workspace;
  /** The event streams of the pages that have this project open. */
  readonly streams: Set<ServerResponse>;
  /** Sends an event to every one of them. */
  readonly send: (event: ServerEvent) => void;
  /** Watches the run records for as long as a page listens. Await `ready` before saying hello. */
  readonly watchRuns: () => RunWatch;
  /** Stops watching when the last page has gone. */
  readonly unwatchRuns: () => void;
}

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const registryFailure = (e: unknown): never => {
  if (e instanceof RegistryError) throw new HttpError(409, "failed", e.message);
  throw e;
};

export function writeEvent(res: ServerResponse, event: ServerEvent): void {
  res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

export class ProjectHost {
  readonly registry: Registry;
  readonly #pollMs: number | undefined;
  readonly #open = new Map<string, OpenProject>();
  /** Asked before a project is removed: a reason not to, or null. */
  busy: (id: string) => string | null = () => null;

  constructor(options: { readonly registry: Registry; readonly pollMs?: number | undefined }) {
    this.registry = options.registry;
    this.#pollMs = options.pollMs;
  }

  entries(): readonly RegistryEntry[] {
    try {
      return this.registry.list();
    } catch (e) {
      return registryFailure(e);
    }
  }

  /**
   * The project a request names in its path (`/api/p/:project/...`). Fails
   * with 404 for anything that is not the ID of a tracked project, and for a
   * project whose folder has gone.
   */
  of(request: FastifyRequest): Promise<OpenProject> {
    return this.open((request.params as { project?: unknown }).project);
  }

  async open(id: unknown): Promise<OpenProject> {
    if (typeof id !== "string" || !PROJECT_ID_PATTERN.test(id)) throw new HttpError(404, "not-found", "no such project");
    const entry = this.entries().find((p) => p.id === id);
    if (!entry) {
      this.#drop(id);
      throw new HttpError(404, "not-found", "this project is not tracked here; it may have been removed");
    }
    if (!isDirectory(entry.path)) {
      this.#drop(id);
      throw new HttpError(404, "not-found", `the folder ${entry.path} is not there any more: it was moved, renamed or deleted`);
    }
    let specRoot = this.#open.get(id)?.workspace.location.specRoot ?? DEFAULT_SPEC_ROOT;
    try {
      const project = await loadProject(entry.path);
      // Without project.toml here, a project found further up is not this one.
      specRoot = project.projectRoot === entry.path ? project.specRoot : DEFAULT_SPEC_ROOT;
    } catch {
      // An invalid project.toml: the reader shows what it can, and the inbox says what is wrong.
    }
    const existing = this.#open.get(id);
    if (existing && existing.entry.path === entry.path && existing.workspace.location.specRoot === specRoot) return existing;
    this.#drop(id);

    const workspace = openWorkspace({ location: { projectRoot: entry.path, specRoot }, ...(this.#pollMs === undefined ? {} : { pollMs: this.#pollMs }) });
    const streams = new Set<ServerResponse>();
    const send = (event: ServerEvent): void => {
      for (const res of streams) writeEvent(res, event);
    };
    // One watch of the run records serves every page that has the project
    // open, and none is kept while no page has. A run that ends may change
    // which rules it is listed under, so the revision is looked at again
    // without waiting for the poll.
    let runWatch: RunWatch | null = null;
    const opened: OpenProject = {
      entry,
      workspace,
      streams,
      send,
      watchRuns: () =>
        (runWatch ??= workspace.watchRuns((event) => {
          send(event.type === "run" ? { type: "run", run: event.run } : { type: "run-removed", id: event.id });
          if (event.type === "removed" || event.run.outcome !== "running") workspace.refresh();
        })),
      unwatchRuns: () => {
        if (streams.size > 0) return;
        runWatch?.close();
        runWatch = null;
      },
    };
    this.#open.set(id, opened);
    return opened;
  }

  #drop(id: string): void {
    const opened = this.#open.get(id);
    if (!opened) return;
    this.#open.delete(id);
    for (const res of opened.streams) res.end();
    opened.streams.clear();
    opened.unwatchRuns();
    opened.workspace.close();
  }

  /** Stops tracking a project. Nothing in its folder is touched. */
  remove(id: string): boolean {
    const reason = this.busy(id);
    if (reason !== null) throw new HttpError(409, "failed", reason);
    this.#drop(id);
    try {
      return this.registry.remove(id);
    } catch (e) {
      return registryFailure(e);
    }
  }

  close(): void {
    for (const id of [...this.#open.keys()]) this.#drop(id);
  }
}

// --- The project list -------------------------------------------------------------

const BLANK = { git: null, configured: null, specRoot: null, totals: null, inbox: null, running: null, lastRun: null } as const;

/** One project as the list shows it. Never throws: what cannot be read is said. */
async function describe(host: ProjectHost, entry: RegistryEntry): Promise<TrackedProject> {
  const base = { id: entry.id, path: entry.path, name: entry.name, addedAt: entry.addedAt, lastOpenedAt: entry.lastOpenedAt };
  if (!isDirectory(entry.path)) return { ...base, ...BLANK, state: "missing", problem: "The folder is not there any more: it was moved, renamed or deleted." };
  try {
    const { workspace } = await host.open(entry.id);
    const { location } = workspace;
    const [snapshot, repository, newest, running] = await Promise.all([
      workspace.snapshot(),
      openRepository(entry.path),
      listRuns(location, { limit: 1 }),
      listRuns(location, { limit: 1, outcomes: ["running"] }),
    ]);
    return {
      ...base,
      state: "ok",
      problem: snapshot.problem,
      git: repository !== null,
      configured: existsSync(join(entry.path, CONFIG_PATH)),
      specRoot: location.specRoot,
      totals: { documents: snapshot.summary.totals.documents, rules: snapshot.summary.totals.rules, status: snapshot.summary.totals.status, statuses: snapshot.summary.statuses },
      inbox: snapshot.review ? inboxItems(snapshot.review, snapshot).length : null,
      running: running.runs[0] ?? null,
      lastRun: newest.runs[0] ?? null,
    };
  } catch (e) {
    return { ...base, ...BLANK, state: "unreadable", problem: e instanceof Error ? e.message : String(e) };
  }
}

// --- Choosing a folder ------------------------------------------------------------

export type ChosenFolder = Omit<ChooseFolderResponse, "ok">;
/** Opens the system's folder dialog and resolves with what the person chose. Never rejects. */
export type ChooseFolder = (signal: AbortSignal) => Promise<ChosenFolder>;

const DIALOG_PROMPT = "Choose a project folder to track with SpecKeeper";

/**
 * The folder dialog of macOS, opened by this process through `osascript`, so
 * the browser gets a real absolute path (a page cannot learn one itself).
 * Elsewhere there is none: the page then asks for the path to be typed.
 */
export function systemFolderDialog(platform: NodeJS.Platform = process.platform): ChooseFolder | null {
  if (platform !== "darwin") return null;
  let open: ChildProcess | null = null;
  return (signal) =>
    new Promise<ChosenFolder>((done) => {
      if (open !== null) return done({ result: "failed", path: null, message: "A folder dialog is already open. Look for it behind this window." });
      const child = execFile(
        "/usr/bin/osascript",
        // `activate` first: a dialog that opens behind the browser looks like a button that did nothing.
        ["-e", "tell me to activate", "-e", `POSIX path of (choose folder with prompt ${JSON.stringify(DIALOG_PROMPT)})`],
        { encoding: "utf8", timeout: 10 * 60_000 },
        (error, stdout, stderr) => {
          open = null;
          signal.removeEventListener("abort", stop);
          const path = stdout.replace(/\r?\n$/, "");
          if (!error && isAbsolute(path)) return done({ result: "chosen", path: path.length > 1 ? path.replace(/\/+$/, "") : path, message: null });
          // "User canceled. (-128)"
          if (/-128\b/.test(stderr) || signal.aborted) return done({ result: "cancelled", path: null, message: null });
          done({ result: "failed", path: null, message: `The folder dialog could not be opened: ${(stderr || error?.message || "no answer").trim().slice(0, 300)}. Type the path instead.` });
        },
      );
      open = child;
      const stop = (): void => void child.kill();
      signal.addEventListener("abort", stop, { once: true });
    });
}

// --- Opening a terminal -----------------------------------------------------------

/** Opens the system's terminal in a folder. Rejects when it could not be opened. */
export type OpenTerminal = (folder: string) => Promise<void>;

/** Terminal on macOS, through `open`. Elsewhere there is none, and the page shows no button. */
export function systemTerminal(platform: NodeJS.Platform = process.platform): OpenTerminal | null {
  if (platform !== "darwin") return null;
  return (folder) =>
    new Promise<void>((done, fail) => {
      // No shell: the folder is one argument, whatever its name holds.
      execFile("/usr/bin/open", ["-a", "Terminal", folder], { encoding: "utf8", timeout: 15_000 }, (error, _stdout, stderr) => {
        if (error) fail(new Error((stderr || error.message).trim().slice(0, 300)));
        else done();
      });
    });
}

// --- Whether a folder can be tracked -----------------------------------------------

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
  const blank = { git: false, configured: false, specRoot: DEFAULT_SPEC_ROOT, specFiles: 0, wouldWrite: [], claudeCode: null, notes: [] };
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
  if (!isDirectory(path)) return refuse(path, "not-a-directory", "That is a file, not a folder. Give the folder that holds the project.");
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
    notes,
  };
}

/** `speckeeper init` in a folder, for a route: what the person can do something about is a 409 with the reason. */
export async function setUp(path: string): Promise<Pick<AddProjectResponse, "created" | "filesWritten" | "warnings" | "claudeCode">> {
  try {
    const init = await initProject(path);
    return { created: init.created, filesWritten: [...init.filesWritten], warnings: [...init.warnings], claudeCode: null };
  } catch (e) {
    if (e instanceof LockHeldError || e instanceof ConfigError) throw new HttpError(409, "failed", e.message);
    throw new HttpError(409, "failed", `the folder could not be set up: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const copied = (c: Connection): ClaudeCode => ({ found: c.found, parts: c.parts.map((p) => ({ ...p })) });

// --- Routes -----------------------------------------------------------------------

export function registerProjects(app: FastifyInstance, host: ProjectHost, options: { readonly chooseFolder: ChooseFolder | null; readonly openTerminal: OpenTerminal | null; readonly claudeCode: ClaudeConnector | null }): void {
  const { registry } = host;

  read(app, API.projects, ProjectListResponseSchema, async () => {
    const entries = host.entries();
    return {
      projects: await Promise.all(entries.map((entry) => describe(host, entry))),
      registry: registry.file,
      setAside: registry.setAside(),
      folderDialog: options.chooseFolder !== null,
      terminal: options.openTerminal !== null,
    };
  });

  mutation(app, scoped(API.openTerminal), { body: OpenTerminalRequestSchema, response: OpenTerminalResponseSchema }, async (_body, request) => {
    const { entry } = await host.of(request);
    if (options.openTerminal === null) throw new HttpError(409, "failed", "the workspace cannot open a terminal on this system");
    try {
      await options.openTerminal(entry.path);
    } catch (e) {
      throw new HttpError(409, "failed", `the terminal could not be opened: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { ok: true as const };
  });

  mutation(app, API.chooseFolder, { body: ProjectPathRequestSchema.partial(), response: ChooseFolderResponseSchema }, async (_body, request) => {
    if (options.chooseFolder === null) {
      return { ok: true as const, result: "unsupported" as const, path: null, message: "This system has no folder dialog the workspace can open. Type or paste the folder's path." };
    }
    // The dialog closes with the page that asked for it.
    const gone = new AbortController();
    const onClose = (): void => gone.abort();
    request.raw.socket?.once("close", onClose);
    try {
      return { ok: true as const, ...(await options.chooseFolder(gone.signal)) };
    } finally {
      request.raw.socket?.off("close", onClose);
    }
  });

  mutation(app, API.inspectProject, { body: ProjectPathRequestSchema, response: InspectProjectResponseSchema }, async (body) => {
    try {
      const found = await inspectFolder(registry, body.path);
      return found.ok && options.claudeCode !== null ? { ...found, claudeCode: copied(options.claudeCode.inspect(found.path)) } : found;
    } catch (e) {
      return registryFailure(e);
    }
  });

  mutation(app, API.addProject, { body: AddProjectRequestSchema, response: AddProjectResponseSchema }, async (body) => {
    try {
      const found = await inspectFolder(registry, body.path);
      if (!found.ok) throw new HttpError(found.problem?.code === "already-tracked" || found.problem?.code === "invalid-config" ? 409 : 400, found.problem?.code === "not-found" ? "not-found" : "failed", found.problem?.message ?? "the folder cannot be tracked");
      // Set up first: a folder that cannot be set up is not tracked.
      const init = await setUp(found.path);
      const entry = registry.add(found.path);
      // Last, and only when the page asked for it: the project is tracked whether or not this works.
      const claudeCode = body.connect && options.claudeCode !== null ? copied(await options.claudeCode.connect(found.path)) : null;
      return { ok: true as const, id: entry.id, path: entry.path, name: entry.name, ...init, claudeCode };
    } catch (e) {
      return registryFailure(e);
    }
  });

  mutation(app, API.removeProject, { body: RemoveProjectRequestSchema, response: RemoveProjectResponseSchema }, async (body) => ({ ok: true as const, removed: host.remove(body.id) }));
}
