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
import { existsSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { isAbsolute, join } from "node:path";
import type { ClaudeConnector, Connection } from "../connect/index.ts";
import { openRepository } from "../git/index.ts";
import type { RepositoryCreator } from "../repository/index.ts";
import { CONFIG_PATH, ConfigError, DEFAULT_SPEC_ROOT, loadProject } from "../project/index.ts";
import { initProject } from "../project/init.ts";
import { inspectFolder } from "../projects/track.ts";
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
import type { AddProjectResponse, ClaudeCode, ChooseFolderResponse, ServerEvent, TrackedProject } from "./shared/model.ts";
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

// --- Setting up -------------------------------------------------------------------

/** `speckeeper init` in a folder, for a route: what the person can do something about is a 409 with the reason. */
export async function setUp(path: string): Promise<Pick<AddProjectResponse, "created" | "filesWritten" | "warnings" | "claudeCode" | "repository">> {
  try {
    const init = await initProject(path);
    return { created: init.created, filesWritten: [...init.filesWritten], warnings: [...init.warnings], claudeCode: null, repository: null };
  } catch (e) {
    if (e instanceof LockHeldError || e instanceof ConfigError) throw new HttpError(409, "failed", e.message);
    throw new HttpError(409, "failed", `the folder could not be set up: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const copied = (c: Connection): ClaudeCode => ({ found: c.found, parts: c.parts.map((p) => ({ ...p })) });

// --- Routes -----------------------------------------------------------------------

export function registerProjects(app: FastifyInstance, host: ProjectHost, options: { readonly chooseFolder: ChooseFolder | null; readonly openTerminal: OpenTerminal | null; readonly claudeCode: ClaudeConnector | null; readonly repositories: RepositoryCreator | null }): void {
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
      if (!found.ok) return found;
      const plan = found.git || options.repositories === null ? null : await options.repositories.inspect(found.path);
      return {
        ...found,
        claudeCode: options.claudeCode === null ? null : copied(options.claudeCode.inspect(found.path)),
        repository: plan === null ? null : { ...plan, ignores: [...plan.ignores] },
      };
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
      // After the set-up, so that the first commit holds it. The project is tracked whether or not this works.
      const made = body.repository !== "none" && !found.git && options.repositories !== null ? await options.repositories.create(found.path, { github: body.repository === "github" }) : null;
      // Last, and only when the page asked for it: the project is tracked whether or not this works.
      const claudeCode = body.connect && options.claudeCode !== null ? copied(await options.claudeCode.connect(found.path)) : null;
      return { ok: true as const, id: entry.id, path: entry.path, name: entry.name, ...init, claudeCode, repository: made === null ? null : { ...made, notes: [...made.notes] } };
    } catch (e) {
      return registryFailure(e);
    }
  });

  mutation(app, API.removeProject, { body: RemoveProjectRequestSchema, response: RemoveProjectResponseSchema }, async (body) => ({ ok: true as const, removed: host.remove(body.id) }));
}
