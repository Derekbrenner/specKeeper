/**
 * Where sync stands, and automatic sync's routes (GIT-07, REV-01, UI-09).
 *
 * `API.syncStatus` is the gate 2 loop at a glance: the last synced commit, how
 * far HEAD is ahead of it, the code no document covers, what waits in the
 * inbox, and whether the last attempt left something unanalyzed. It reads
 * Git, the checkpoint and the newest run record; it sends and writes nothing.
 *
 * `API.automaticSync` shows and changes automatic sync of the project
 * (automatic.ts). Turning it on is refused unless the request carries the
 * digest of the disclosure the page showed.
 */
import type { FastifyInstance } from "fastify";
import { evidencePath } from "../evidence/index.ts";
import { countCommits, currentBranch, fileStates, headCommit, openRepository, UNKNOWN_REVISION } from "../git/index.ts";
import { openModel } from "../model/index.ts";
import { DETACHED_BRANCH, readSyncFile, syncStart } from "../review/index.ts";
import { listRuns } from "../runs/index.ts";
import { mutation, read, scoped } from "./app.ts";
import type { AutomaticController } from "./automatic.ts";
import { currentProject } from "./extras.ts";
import type { OpenProject, ProjectHost } from "./projects.ts";
import { API } from "./shared/api.ts";
import { AutomaticSyncChangeSchema, AutomaticSyncRequestSchema, AutomaticSyncResponseSchema, SyncStatusSchema } from "./shared/model.ts";
import type { SyncStatus } from "./shared/model.ts";

/** The folders that hold these files, as `speckeeper document` would be given them. */
export function foldersOf(paths: readonly string[]): string[] {
  return [...new Set(paths.map((p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : p)))].sort();
}

export async function syncStatus(opened: OpenProject, automatic: AutomaticController, env: NodeJS.ProcessEnv | undefined): Promise<SyncStatus> {
  const { workspace, entry } = opened;
  const { location } = workspace;
  const [snapshot, repository, newest, auto] = await Promise.all([workspace.snapshot(), openRepository(entry.path), listRuns(location, { command: "sync", limit: 1 }), automatic.status(opened)]);
  const project = await currentProject(location).catch(() => null);
  let model = project?.model.name ?? "unknown";
  let notices: string[] = [];
  try {
    if (project) {
      const opening = openModel(project, { env });
      [model, notices] = [opening.model, [...opening.notices]];
    }
  } catch (e) {
    notices = [e instanceof Error ? e.message : String(e)];
  }
  const review = snapshot.review;
  const uncoveredPaths = [...(review?.uncoveredPaths ?? [])];
  const lastRun = newest.runs[0] ?? null;
  const common = {
    configured: project?.configured ?? false,
    uncoveredPaths,
    uncoveredFolders: foldersOf(uncoveredPaths),
    disputes: review?.disputes.length ?? 0,
    regressions: review?.regressions.length ?? 0,
    lastRun,
    model,
    notices,
    automatic: auto,
  };
  const none = { branch: null, head: null, lastSyncedCommit: null, inheritedFrom: null, ahead: null, held: false, uncommittedSpecs: [] };
  if (repository === null) return { ...common, ...none, git: false, state: "no-git" };
  const head = await headCommit(repository);
  if (head === UNKNOWN_REVISION) return { ...common, ...none, git: true, state: "no-commits" };
  const branch = await currentBranch(repository);

  const specFiles = snapshot.documents.flatMap((d) => (d.id === null ? [d.path] : [d.path, evidencePath(d.id)]));
  const states = await fileStates(repository, specFiles);
  const uncommittedSpecs = specFiles.filter((f) => (states.get(f) ?? "clean") !== "clean").sort();

  let state: SyncStatus["state"] = "never";
  let lastSyncedCommit: string | null = null;
  let inheritedFrom: string | null = null;
  let ahead: number | null = null;
  try {
    const start = await syncStart(repository, readSyncFile(location), branch ?? DETACHED_BRANCH, head);
    if (start.kind === "gap") [state, lastSyncedCommit] = ["gap", start.commit];
    else if (start.kind !== "none") {
      lastSyncedCommit = start.commit;
      inheritedFrom = start.kind === "inherited" ? start.from : null;
      ahead = start.commit === head ? 0 : await countCommits(repository, start.commit, head);
      state = start.commit === head ? "up-to-date" : "ahead";
    }
  } catch (e) {
    // The checkpoint file cannot be read: `sync` says the same, and what to do.
    notices = [...notices, e instanceof Error ? e.message : String(e)];
  }
  const held = lastRun !== null && lastRun.outcome !== "running" && lastRun.revision === head && (state === "ahead" || state === "gap");
  return { ...common, notices, git: true, branch, head, state, lastSyncedCommit, inheritedFrom, ahead, held, uncommittedSpecs };
}

export function registerSync(app: FastifyInstance, host: ProjectHost, automatic: AutomaticController, options: { readonly env: NodeJS.ProcessEnv | undefined }): void {
  read(app, scoped(API.syncStatus), SyncStatusSchema, async (request) => syncStatus(await host.of(request), automatic, options.env));

  read(app, scoped(API.automaticSync), AutomaticSyncResponseSchema, async (request) => {
    const opened = await host.of(request);
    const status = await syncStatus(opened, automatic, options.env);
    return { status: status.automatic, disclosure: await automatic.disclosure(opened, status.state === "ahead" || status.state === "up-to-date" ? status.ahead : null, status.git) };
  });

  mutation(app, scoped(API.automaticSync), { body: AutomaticSyncRequestSchema, response: AutomaticSyncChangeSchema }, async (body, request) => {
    const opened = await host.of(request);
    const git = (await openRepository(opened.entry.path)) !== null;
    return { ok: true as const, status: await automatic.change(opened, body, git) };
  });
}
