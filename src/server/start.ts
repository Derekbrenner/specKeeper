/**
 * Starting a command from the workspace (UI-08): the plan of `document` before
 * anything runs, the map of the project into features (UI-14), the run itself,
 * and the answer to its question whether what it previewed may be sent.
 *
 * The run is `documentCode`, the function `speckeeper document` calls, in this
 * process. It is not awaited by the request that starts it: the request
 * answers as soon as the run has recorded its outbound preview and waits for
 * approval (or has ended, when nothing could be sent). From then on the run is
 * a run like any other: its record is watched and pushed to the page
 * (`run` events), `API.cancelRun` stops it, and `API.approveRun` answers the
 * `approve` hook it waits in. Nothing is sent before that answer is yes.
 *
 * A `document` request that carries a feature map is the import that
 * `speckeeper document --pick` runs: the map goes to `documentCode` as it is,
 * with the closing audit unless it was left out. `audit` is started the same
 * way, with `auditSpec` (UI-15), and `API.undoAudit` takes one back (UI-16).
 *
 * `sync` is started the same way, with `syncCommits`. A sync that finds HEAD
 * already synced records no run; the answer then carries no run and says so.
 * Automatic sync (automatic.ts) starts its runs through `launchSync` too, so
 * that they are in the same job table: cancel reaches them, a project with one
 * at work is not removed, and none outlives the server.
 */
import type { FastifyInstance } from "fastify";
import { loadSpecSet } from "../documents/index.ts";
import { fileStates, headCommit, openRepository } from "../git/index.ts";
import { openModel } from "../model/index.ts";
import { auditSpec, describeDomain, documentCode, importSession, normalizeRoot, pickFolders, planDocuments, surveyFiles, syncCommits, undoAudit, undoableAudit } from "../pipeline/index.ts";
import type { SessionApprovalRequest, SessionReport, SyncApprovalRequest, SyncOptions, SyncReport } from "../pipeline/index.ts";
import { ConfigError, DEFAULT_EXCLUDE, relativePathProblem } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import { getRun, runSummary } from "../runs/index.ts";
import type { RunDetail } from "../runs/index.ts";
import { LockHeldError } from "../write/index.ts";
import { HttpError, mutation, read, scoped } from "./app.ts";
import { currentProject } from "./extras.ts";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { cleanPath } from "../projects/track.ts";
import { setUp } from "./projects.ts";
import type { OpenProject, ProjectHost } from "./projects.ts";
import { API } from "./shared/api.ts";
import {
  AddProjectResponseSchema,
  ApproveRunRequestSchema,
  ApproveRunResponseSchema,
  PickFoldersResponseSchema,
  PlanResponseSchema,
  SessionAnswerResponseSchema,
  SessionImportRequestSchema,
  SessionImportResponseSchema,
  StartRunRequestSchema,
  StartRunResponseSchema,
  UndoAuditRequestSchema,
  UndoAuditResponseSchema,
} from "./shared/model.ts";
import type { PlanResponse, SessionImportResponse, SessionResult, StartRunRequest } from "./shared/model.ts";
import { z } from "zod";

/** A run this server started and has not seen end. */
interface Job {
  readonly projectId: string;
  /** Null until the run exists. */
  runId: string | null;
  readonly stop: AbortController;
  /** Answers the question the run waits in; null when it is not waiting. */
  answer: ((approve: boolean) => void) | null;
  /** Settles when the run is over, whatever its outcome. Never rejects. */
  done: Promise<void>;
  /**
   * For a session import: what it did, with the words it cites. It is given
   * to the request that answers the run's question and to nothing else: no
   * record, no event and no log holds it (PRV-04). Null for any other run.
   */
  session?: Promise<SessionReport | null>;
}

/** A session report as the importer's page is shown it. */
function sessionResult(report: SessionReport): SessionResult {
  const use = (u: { address: string; event: string; bytes: readonly [number, number]; quote: string }): { address: string; event: string; bytes: [number, number]; quote: string } => ({ address: u.address, event: u.event, bytes: [u.bytes[0], u.bytes[1]], quote: u.quote });
  const match = report.match === null ? null : { ...report.match, commits: report.match.commits.map((c) => ({ ...c, files: [...c.files], basis: [...c.basis] })) };
  return {
    ok: report.ok,
    outcome: report.outcome,
    reason: report.reason,
    runId: report.runId,
    diagnostics: report.diagnostics.map((d) => ({ path: d.path, line: d.line, message: d.message })),
    import: report.import === null ? null : { ...report.import, byActor: { ...report.import.byActor }, ignoredFields: [...report.import.ignoredFields] },
    match,
    confirmed: report.confirmed.map(use),
    rationale: report.rationale.map((u) => ({ ...use(u), line: u.line })),
    context: report.context.map(use),
    cancelled: report.cancelled.map((u) => ({ ...use(u), kind: u.kind, reason: u.reason })),
    ignored: report.ignored.map((u) => ({ ...use(u), kind: u.kind, reason: u.reason })),
    rejected: report.rejected.map((r) => ({ kind: r.kind, address: r.address ?? null, reason: r.reason })),
    notAnalyzed: [...report.notAnalyzed],
    errors: [...report.errors],
    filesWritten: report.write.outcome === "written" ? [...report.write.filesWritten] : [],
    diff: report.outcome === "dry-run" ? report.write.diff : "",
    model: report.model,
    provider: report.provider,
  };
}

/** A sync started here. `ready` settles like `launch`; `report` when the run is over. Neither is awaited by the other. */
export interface StartedSync {
  /** The run's ID once it waits for approval or is over; null when HEAD was already synced and no run was recorded. Rejects when no run came to exist. */
  readonly ready: Promise<string | null>;
  /** Never rejects: null when the sync threw. */
  readonly report: Promise<SyncReport | null>;
}

export interface RunStarter {
  /**
   * Starts `syncCommits` as a job of this server. Without `decide` the run
   * waits for `API.approveRun`; with it, `decide` answers in its place, as
   * automatic sync does.
   */
  readonly launchSync: (opened: OpenProject, project: Project, options: SyncOptions, decide?: (asked: SyncApprovalRequest) => Promise<boolean | { readonly pause: string }>) => StartedSync;
  /** The diff a dry-run sync started here would have written; null for any other run, and after a restart. */
  readonly wouldWrite: (runId: string) => string | null;
  /** Whether a run started here is at work in the project. */
  readonly atWork: (projectId: string) => boolean;
  /** Stops every run this server started and waits for them to end, so that none outlives the server holding a lock. */
  readonly close: () => Promise<void>;
  /** Stops a run of this server at once; `requestCancel` reaches it too, at its next check. */
  readonly stop: (runId: string) => void;
  /** Whether a run waits, in this server, for the answer `API.approveRun` gives. A run started in a terminal waits there instead. */
  readonly waiting: (runId: string) => boolean;
}

const fail = (e: unknown): never => {
  // Another command is writing, or project.toml is not usable: the person can do something about both.
  if (e instanceof LockHeldError) throw new HttpError(409, "failed", e.message);
  if (e instanceof ConfigError) throw new HttpError(409, "failed", e.message);
  throw e;
};

export function registerStart(app: FastifyInstance, host: ProjectHost, options: { readonly env: NodeJS.ProcessEnv | undefined }): RunStarter {
  const jobs = new Set<Job>();
  const jobOf = (runId: string): Job | undefined => [...jobs].find((j) => j.runId === runId);
  host.busy = (id) => ([...jobs].some((j) => j.projectId === id) ? "a run started here is at work in this project; cancel it or wait for it to end, then remove the project" : null);

  const project = async (opened: OpenProject): Promise<Project> => {
    try {
      return await currentProject(opened.workspace.location);
    } catch (e) {
      return fail(e);
    }
  };
  const record = async (opened: OpenProject, id: string): Promise<RunDetail> => {
    const run = await getRun(opened.workspace.location, id);
    if (run === null) throw new HttpError(404, "not-found", "no record of such a run; it may have been purged");
    return run;
  };

  // --- The plan ---------------------------------------------------------------

  read(app, scoped(API.plan), PlanResponseSchema, async (request): Promise<PlanResponse> => {
    const opened = await host.of(request);
    const p = await project(opened);
    // Without project.toml the exclusions `init` would write apply (PRV-01), as they do in `document`.
    const source = { projectRoot: p.projectRoot, specRoot: p.specRoot, exclude: p.configured ? p.exclude : DEFAULT_EXCLUDE };
    try {
      const [survey, set, repository] = await Promise.all([surveyFiles(source, []), loadSpecSet(p), openRepository(p.projectRoot)]);
      const planned = planDocuments(set, survey.files, survey.roots);
      const dirty = repository ? await fileStates(repository, planned.flatMap((d) => (d.existing ? [d.existing.path] : []))) : new Map<string, string>();
      return {
        git: survey.tracked,
        revision: await headCommit(repository),
        configured: p.configured,
        specRoot: p.specRoot,
        model: p.model.name,
        notices: [...openModel(p, { env: options.env }).notices],
        files: survey.files.length,
        leftOut: survey.leftOut,
        documents: planned.map((d) => ({
          key: d.key,
          existing: d.existing,
          paths: [...d.paths],
          files: [...d.files],
          blocked: d.blocked,
          uncommitted: d.existing !== null && (dirty.get(d.existing.path) ?? "clean") !== "clean",
        })),
      };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(409, "failed", e instanceof Error ? e.message : String(e));
    }
  });

  // The page says that names and the README's headings are sent, and to whom, beside the button that asks for this: pressing it is the approval.
  mutation(app, scoped(API.pickFolders), { body: z.object({}), response: PickFoldersResponseSchema }, async (_body, request) => {
    const opened = await host.of(request);
    const p = await project(opened);
    const job: Job = { projectId: opened.entry.id, runId: null, stop: new AbortController(), answer: null, done: Promise.resolve() };
    const work = pickFolders(p, { readme: true, signal: job.stop.signal, env: options.env }, { started: (id) => (job.runId = id), approve: async () => true });
    jobs.add(job);
    job.done = work.then(
      () => {},
      () => {},
    ).finally(() => {
      jobs.delete(job);
      opened.workspace.refresh();
    });
    const report = await work.catch(fail);
    if (report.outcome !== "picked") throw new HttpError(409, "failed", report.reason ?? "no folders were chosen");
    return {
      ok: true as const,
      runId: report.runId,
      about: report.about,
      leftOut: report.leftOut,
      picks: report.picks.map((x) => ({ ...x })),
      features: report.features.map((f) => ({ name: f.name, scope: f.scope, reason: f.reason, keys: [...f.keys], paths: [...f.paths] })),
      omitted: report.omitted.map((x) => ({ ...x })),
    };
  });

  // --- Setting up a tracked folder that has no project.toml --------------------------

  mutation(app, scoped(API.setUp), { body: z.object({}), response: AddProjectResponseSchema }, async (_body, request) => {
    const opened = await host.of(request);
    try {
      return { ok: true as const, id: opened.entry.id, path: opened.entry.path, name: opened.entry.name, ...(await setUp(opened.entry.path)) };
    } finally {
      opened.workspace.refresh();
    }
  });

  // --- Starting ---------------------------------------------------------------

  /**
   * Starts the command and resolves when its run waits for approval or is
   * over, with the run's ID. Rejects when no run came to exist: the lock is
   * held, or an option is wrong.
   */
  const launch = (opened: OpenProject, p: Project, body: Extract<StartRunRequest, { command: "document" }>): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      const job: Job = { projectId: opened.entry.id, runId: null, stop: new AbortController(), answer: null, done: Promise.resolve() };
      const mapped = body.features !== undefined;
      // As `speckeeper document` records them, so that the run reads as the command it is.
      const flags = [
        ...(body.dryRun ? ["--dry-run"] : []),
        ...(body.allowDirty ? ["--allow-dirty"] : []),
        ...(mapped && body.audit === false ? ["--no-audit"] : []),
        ...(body.model === undefined ? [] : [`--model=${body.model}`]),
        ...(body.maxRules === undefined ? [] : [`--max-rules=${body.maxRules}`]),
      ];
      // With a map this is the import `speckeeper document --pick` runs (UI-14): a document per feature from what is
      // found in its files, the implementation document, the product document, the decisions and the audit.
      const work = Promise.resolve().then(() => documentCode(
        p,
        {
          paths: body.paths,
          ...(mapped ? { features: body.features, about: body.about, audit: body.audit !== false } : {}),
          dryRun: body.dryRun,
          allowDirty: body.allowDirty,
          model: body.model,
          maxRules: body.maxRules,
          // A mapped run says so, because its paths alone would give other documents.
          args: [...(mapped ? ["--pick"] : []), ...body.paths, ...flags],
          trigger: "manual",
          signal: job.stop.signal,
          env: options.env,
        },
        {
          progress: (event) => {
            if (event.type === "started") job.runId = event.runId;
          },
          // The run has recorded its preview as pending. It waits here for `API.approveRun`, or for cancel, which rejects around this.
          approve: (asked) =>
            new Promise<boolean>((answer) => {
              job.answer = (approve) => {
                job.answer = null;
                answer(approve);
              };
              asked.signal.addEventListener("abort", () => (job.answer = null), { once: true });
              resolve(asked.runId);
            }),
          // Without Git a write cannot be undone (APP-04). The page asked before it started, and said so with `acceptNoUndo`.
          confirmWrite: async () => body.acceptNoUndo === true,
        },
      ));
      jobs.add(job);
      job.done = work.then(
        (report) => {
          resolve(report.runId);
        },
        (e: unknown) => {
          // After the run exists, its record says what went wrong.
          if (job.runId !== null) resolve(job.runId);
          else reject(e);
        },
      ).finally(() => {
        jobs.delete(job);
        opened.workspace.refresh();
      });
    });

  /**
   * Starts `speckeeper audit` (UI-15) and resolves when its run waits for
   * approval or is over, with the run's ID; with null when the specification
   * has no rule, so that there is nothing to audit and no run. Once approved
   * it asks nothing further: whether a write without Git is accepted was said
   * with the request.
   */
  const launchAudit = (opened: OpenProject, p: Project, body: Extract<StartRunRequest, { command: "audit" }>): Promise<string | null> =>
    new Promise<string | null>((resolve, reject) => {
      const job: Job = { projectId: opened.entry.id, runId: null, stop: new AbortController(), answer: null, done: Promise.resolve() };
      // As `speckeeper audit` records them.
      const flags = [...(body.dryRun ? ["--dry-run"] : []), ...(body.allowDirty ? ["--allow-dirty"] : []), ...(body.model === undefined ? [] : [`--model=${body.model}`])];
      const work = Promise.resolve().then(() =>
        auditSpec(
          p,
          { dryRun: body.dryRun, allowDirty: body.allowDirty, model: body.model, args: flags, trigger: "manual", signal: job.stop.signal, env: options.env },
          {
            progress: (event) => {
              if (event.type === "started") job.runId = event.runId;
            },
            approve: (asked) =>
              new Promise<boolean>((answer) => {
                job.answer = (approve) => {
                  job.answer = null;
                  answer(approve);
                };
                asked.signal.addEventListener("abort", () => (job.answer = null), { once: true });
                resolve(asked.runId);
              }),
            confirmWrite: async () => body.acceptNoUndo === true,
          },
        ),
      );
      jobs.add(job);
      job.done = work.then(
        (report) => resolve(report.runId),
        (e: unknown) => {
          if (job.runId !== null) resolve(job.runId);
          else reject(e);
        },
      ).finally(() => {
        jobs.delete(job);
        opened.workspace.refresh();
      });
    });

  /**
   * Starts `speckeeper domain` (ONT-04 of the workspace) and resolves when its
   * run waits for approval of what it would send, or is over, with the run's
   * ID; with null when the specification has no rule, so that there is no
   * run. Once that is approved it asks nothing further: every entry is
   * checked by a program and written, and no result waits for anybody.
   */
  const launchDomain = (opened: OpenProject, p: Project, body: Extract<StartRunRequest, { command: "domain" }>): Promise<string | null> =>
    new Promise<string | null>((resolve, reject) => {
      const job: Job = { projectId: opened.entry.id, runId: null, stop: new AbortController(), answer: null, done: Promise.resolve() };
      // As `speckeeper domain` records them.
      const flags = [...(body.dryRun ? ["--dry-run"] : []), ...(body.model === undefined ? [] : [`--model=${body.model}`])];
      const work = Promise.resolve().then(() =>
        describeDomain(
          p,
          { dryRun: body.dryRun, model: body.model, args: flags, trigger: "manual", signal: job.stop.signal, env: options.env },
          {
            progress: (event) => {
              if (event.type === "started") job.runId = event.runId;
            },
            approve: (asked) =>
              new Promise<boolean>((answer) => {
                job.answer = (approve) => {
                  job.answer = null;
                  answer(approve);
                };
                asked.signal.addEventListener("abort", () => (job.answer = null), { once: true });
                resolve(asked.runId);
              }),
            confirmWrite: async () => body.acceptNoUndo === true,
          },
        ),
      );
      jobs.add(job);
      job.done = work.then(
        (report) => resolve(report.runId),
        (e: unknown) => {
          if (job.runId !== null) resolve(job.runId);
          else reject(e);
        },
      ).finally(() => {
        jobs.delete(job);
        opened.workspace.refresh();
      });
    });

  /** A folder without Git: what a run writes there cannot be undone with Git, which the person has to have accepted (APP-04). */
  const refuseWithoutGit = async (p: Project, body: { readonly dryRun?: boolean | undefined; readonly acceptNoUndo?: boolean | undefined }, also = ""): Promise<void> => {
    if (!body.dryRun && !body.acceptNoUndo && (await openRepository(p.projectRoot)) === null) {
      throw new HttpError(409, "failed", `this folder is not in a Git repository, so what the run writes cannot be undone with Git${also}; say that this is accepted, or start a dry run`);
    }
  };

  const startAudit = async (opened: OpenProject, body: Extract<StartRunRequest, { command: "audit" }>): Promise<{ ok: true; run: ReturnType<typeof runSummary> | null; preview: RunDetail["preview"]; nothing: string | null }> => {
    const p = await project(opened);
    await refuseWithoutGit(p, body, " (the audit keeps a copy of its own, which its undo button uses)");
    let id: string | null;
    try {
      id = await launchAudit(opened, p, body);
    } catch (e) {
      if (e instanceof LockHeldError || e instanceof ConfigError) return fail(e);
      const message = e instanceof Error ? e.message : String(e);
      // An earlier audit that was killed while writing has to be undone first; anything else is a wrong option, such as a model name that is not one.
      const interrupted = /was interrupted while it was writing/.test(message);
      throw new HttpError(interrupted ? 409 : 400, interrupted ? "failed" : "invalid-request", message);
    }
    if (id === null) return { ok: true as const, run: null, preview: null, nothing: "the specification has no rules to audit; nothing was sent" };
    const run = await record(opened, id);
    return { ok: true as const, run: runSummary(run), preview: run.preview, nothing: null };
  };

  const startDomain = async (opened: OpenProject, body: Extract<StartRunRequest, { command: "domain" }>): Promise<{ ok: true; run: ReturnType<typeof runSummary> | null; preview: RunDetail["preview"]; nothing: string | null }> => {
    const p = await project(opened);
    await refuseWithoutGit(p, body);
    let id: string | null;
    try {
      id = await launchDomain(opened, p, body);
    } catch (e) {
      if (e instanceof LockHeldError || e instanceof ConfigError) return fail(e);
      // A wrong option, such as a model name that is not one.
      throw new HttpError(400, "invalid-request", e instanceof Error ? e.message : String(e));
    }
    if (id === null) return { ok: true as const, run: null, preview: null, nothing: "the specification has no rules to make a domain model from; nothing was sent" };
    const run = await record(opened, id);
    return { ok: true as const, run: runSummary(run), preview: run.preview, nothing: null };
  };

  const dryDiffs = new Map<string, string>();
  const launchSync: RunStarter["launchSync"] = (opened, p, syncOptions, decide) => {
    const job: Job = { projectId: opened.entry.id, runId: null, stop: new AbortController(), answer: null, done: Promise.resolve() };
    let report!: Promise<SyncReport | null>;
    const ready = new Promise<string | null>((resolve, reject) => {
      const work = Promise.resolve().then(() =>
        syncCommits(
          p,
          { ...syncOptions, signal: job.stop.signal, env: options.env },
          {
            progress: (event) => {
              if (event.type === "started") job.runId = event.runId;
            },
            approve: (asked) => {
              if (decide) {
                // Nobody is asked: the run's ID is known all the same, for whoever watches.
                resolve(asked.runId);
                return decide(asked);
              }
              return new Promise<boolean>((answer) => {
                job.answer = (approve) => {
                  job.answer = null;
                  answer(approve);
                };
                asked.signal.addEventListener("abort", () => (job.answer = null), { once: true });
                resolve(asked.runId);
              });
            },
          },
        ),
      );
      jobs.add(job);
      report = work.then(
        (done) => {
          if (done.outcome === "dry-run" && done.runId !== null && done.write.diff !== "") {
            dryDiffs.set(done.runId, done.write.diff);
            // The newest few: a dry run is looked at when it ends, not next week.
            for (const old of [...dryDiffs.keys()].slice(0, -20)) dryDiffs.delete(old);
          }
          resolve(done.runId);
          return done;
        },
        (e: unknown) => {
          if (job.runId !== null) resolve(job.runId);
          else reject(e);
          return null;
        },
      );
      job.done = report.then(() => undefined).finally(() => {
        jobs.delete(job);
        opened.workspace.refresh();
      });
    });
    // Whoever does not look at `ready` must not bring the process down with it.
    ready.catch(() => {});
    return { ready, report };
  };

  const startSync = async (opened: OpenProject, body: Extract<StartRunRequest, { command: "sync" }>): Promise<{ ok: true; run: ReturnType<typeof runSummary> | null; preview: RunDetail["preview"]; nothing: string | null }> => {
    if (body.from !== undefined && body.baseline) throw new HttpError(400, "invalid-request", "give a commit to sync from, or ask for a baseline, not both");
    const p = await project(opened);
    // As `speckeeper sync` records them.
    const flags = [
      ...(body.from === undefined ? [] : [`--from=${body.from}`]),
      ...(body.baseline ? ["--baseline"] : []),
      ...(body.dryRun ? ["--dry-run"] : []),
      ...(body.allowDirty ? ["--allow-dirty"] : []),
      ...(body.model === undefined ? [] : [`--model=${body.model}`]),
    ];
    const started = launchSync(opened, p, { from: body.from, baseline: body.baseline, dryRun: body.dryRun, allowDirty: body.allowDirty, model: body.model, args: flags, trigger: "manual" });
    let id: string | null;
    try {
      id = await started.ready;
    } catch (e) {
      if (e instanceof LockHeldError || e instanceof ConfigError) return fail(e);
      // No Git, no commit yet, a name that is no commit, a model name that is not one: the person can do something about each.
      const message = e instanceof Error ? e.message : String(e);
      throw new HttpError(/not in a Git repository|no commit yet/.test(message) ? 409 : 400, /not in a Git repository|no commit yet/.test(message) ? "failed" : "invalid-request", message);
    }
    if (id === null) return { ok: true as const, run: null, preview: null, nothing: (await started.report)?.reason ?? "HEAD is the last synced commit; there is nothing new" };
    const run = await record(opened, id);
    return { ok: true as const, run: runSummary(run), preview: run.preview, nothing: null };
  };

  mutation(app, scoped(API.startRun), { body: StartRunRequestSchema, response: StartRunResponseSchema }, async (body, request) => {
    const opened = await host.of(request);
    if (body.command === "sync") return startSync(opened, body);
    if (body.command === "audit") return startAudit(opened, body);
    if (body.command === "domain") return startDomain(opened, body);
    if (body.features === undefined && (body.about !== undefined || body.audit !== undefined)) throw new HttpError(400, "invalid-request", "about and audit go with a feature map; without features there is neither a product document nor a closing audit");
    for (const path of body.paths) {
      const root = normalizeRoot(path);
      const problem = root === "." ? null : relativePathProblem(root);
      if (problem !== null) throw new HttpError(400, "invalid-request", `${JSON.stringify(path.slice(0, 200))} ${problem}`);
    }
    const p = await project(opened);
    await refuseWithoutGit(p, body);
    let id: string;
    try {
      id = await launch(opened, p, body);
    } catch (e) {
      if (e instanceof LockHeldError || e instanceof ConfigError) return fail(e);
      const message = e instanceof Error ? e.message : String(e);
      // An earlier audit that was killed while writing has to be undone before an import that ends with one.
      if (/was interrupted while it was writing/.test(message)) throw new HttpError(409, "failed", message);
      // A wrong option, such as a model name that is not one, or a feature map that does not hold.
      throw new HttpError(400, "invalid-request", message);
    }
    const run = await record(opened, id);
    return { ok: true as const, run: runSummary(run), preview: run.preview, nothing: null };
  });

  const sessionResults = new Map<string, { readonly projectId: string; readonly report: Promise<SessionReport | null> }>();

  // --- Session import (`speckeeper session`) ------------------------------------------

  /**
   * Starts `importSession` and resolves when its run waits for approval of
   * what it would send, or is over. An export that cannot be read and a
   * session that matches no commit end without a run. The report is only
   * ever handed to the request that asked (PRV-04).
   */
  mutation(app, scoped(API.importSession), { body: SessionImportRequestSchema, response: SessionImportResponseSchema }, async (body, request): Promise<SessionImportResponse> => {
    const opened = await host.of(request);
    const p = await project(opened);
    const typed = cleanPath(body.file);
    const file = isAbsolute(typed) ? resolve(typed) : resolve(p.projectRoot, typed);
    // As `speckeeper session` records it: a path in the project relative to it, one outside by its whole name.
    const inside = relative(p.projectRoot, file).split(sep).join("/");
    const recorded = inside.startsWith("../") || isAbsolute(inside) ? file : inside;
    const flags = [
      ...(body.commit === undefined ? [] : [`--commit=${body.commit}`]),
      ...(body.dryRun ? ["--dry-run"] : []),
      ...(body.allowDirty ? ["--allow-dirty"] : []),
      ...(body.model === undefined ? [] : [`--model=${body.model}`]),
    ];
    const job: Job = { projectId: opened.entry.id, runId: null, stop: new AbortController(), answer: null, done: Promise.resolve() };
    let notices: readonly string[] = [];
    type Ready = { asked: SessionApprovalRequest } | { report: SessionReport };
    let ready: Ready;
    try {
      ready = await new Promise<Ready>((settle, reject) => {
        const work = Promise.resolve().then(() =>
          importSession(
            p,
            file,
            { commit: body.commit, dryRun: body.dryRun, allowDirty: body.allowDirty, model: body.model, args: [recorded, ...flags], trigger: "manual", signal: job.stop.signal, env: options.env },
            {
              progress: (event) => {
                if (event.type !== "started") return;
                job.runId = event.runId;
                notices = event.notices;
              },
              approve: (asked) =>
                new Promise<boolean>((answer) => {
                  job.answer = (approve) => {
                    job.answer = null;
                    answer(approve);
                  };
                  asked.signal.addEventListener("abort", () => (job.answer = null), { once: true });
                  settle({ asked });
                }),
            },
          ),
        );
        jobs.add(job);
        job.session = work.then(
          (report) => {
            settle({ report });
            return report;
          },
          (e: unknown) => {
            reject(e);
            return null;
          },
        );
        job.done = job.session.then(() => undefined).finally(() => {
          jobs.delete(job);
          // The result stays in memory for the one who answers the run's question, a little while; then it is gone for good.
          const id = job.runId;
          if (id !== null && job.session !== undefined) {
            sessionResults.set(id, { projectId: job.projectId, report: job.session });
            setTimeout(() => sessionResults.delete(id), 10 * 60_000).unref();
          }
          opened.workspace.refresh();
        });
      });
    } catch (e) {
      jobs.delete(job);
      if (e instanceof LockHeldError || e instanceof ConfigError) return fail(e);
      // No Git, no commit yet, a name that is no commit, a file that cannot be read: the person can do something about each.
      const message = e instanceof Error ? e.message : String(e);
      throw new HttpError(/not in a Git repository|no commit yet/.test(message) ? 409 : 400, /not in a Git repository|no commit yet/.test(message) ? "failed" : "invalid-request", message);
    }
    if ("report" in ready) {
      if (job.runId !== null) sessionResults.delete(job.runId);
      const { report } = ready;
      const run = report.runId === null ? null : await getRun(opened.workspace.location, report.runId);
      return { ok: true as const, waiting: false, run: run === null ? null : runSummary(run), preview: run?.preview ?? null, plan: null, notices: [...report.notices], result: sessionResult(report) };
    }
    const { asked } = ready;
    const run = await record(opened, asked.runId);
    const { plan } = asked;
    return {
      ok: true as const,
      waiting: true,
      run: runSummary(run),
      preview: run.preview,
      plan: {
        import: { ...plan.import, byActor: { ...plan.import.byActor }, ignoredFields: [...plan.import.ignoredFields] },
        match: { ...plan.match, commits: plan.match.commits.map((c) => ({ ...c, files: [...c.files], basis: [...c.basis] })) },
        rules: [...plan.rules],
        sent: [...plan.sent],
        toolEventsLeftOut: plan.toolEventsLeftOut,
        assistantEventsLeftOut: plan.assistantEventsLeftOut,
      },
      notices: [...notices],
      result: null,
    };
  });

  mutation(app, scoped(API.answerSession), { body: ApproveRunRequestSchema, response: SessionAnswerResponseSchema }, async (body, request) => {
    const opened = await host.of(request);
    const job = jobOf(body.id);
    const waiting = job?.session !== undefined ? { projectId: job.projectId, report: job.session } : sessionResults.get(body.id);
    if (!waiting || waiting.projectId !== opened.entry.id) {
      await record(opened, body.id);
      throw new HttpError(409, "failed", "this session import is not waiting here: it was started elsewhere, or its result has been given already. The run's record in Activity says how it ended; it holds no session text");
    }
    job?.answer?.(body.approve);
    // Given to this request and to no later one.
    if (job) delete job.session;
    const report = await waiting.report;
    // Given once.
    sessionResults.delete(body.id);
    opened.workspace.refresh();
    if (report === null) throw new HttpError(409, "failed", "the import failed before it could say why; the run's record in Activity may say more");
    return { ok: true as const, result: sessionResult(report) };
  });

  // --- Undoing an audit (UI-16) ---------------------------------------------------------

  mutation(app, scoped(API.undoAudit), { body: UndoAuditRequestSchema, response: UndoAuditResponseSchema }, async (body, request) => {
    const opened = await host.of(request);
    const p = await project(opened);
    await record(opened, body.id);
    try {
      // The copy is of one audit only. The page of an older one must not take back a newer one.
      const kept = undoableAudit(p);
      if (kept === null || kept.runId !== body.id) throw new HttpError(409, "failed", kept === null ? "there is nothing to undo: this audit was undone already, or its copy was purged" : `the copy that is kept is of a later audit, ${kept.runId}; this one can no longer be undone here`);
      const report = await undoAudit(p, { yes: body.acceptNoUndo === true, env: options.env }).catch(fail);
      if (report.outcome !== "undone" || report.runId === null) throw new HttpError(409, "failed", report.reason ?? "nothing was put back");
      return { ok: true as const, runId: report.runId, filesRestored: [...report.filesRestored], filesDeleted: [...report.filesDeleted] };
    } finally {
      opened.workspace.refresh();
    }
  });

  mutation(app, scoped(API.approveRun), { body: ApproveRunRequestSchema, response: ApproveRunResponseSchema }, async (body, request) => {
    const opened = await host.of(request);
    const job = jobOf(body.id);
    if (!job || job.projectId !== opened.entry.id || job.answer === null) {
      const run = await record(opened, body.id);
      const why =
        run.outcome !== "running"
          ? "this run has ended"
          : run.preview?.approval === "pending"
            ? "this run was not started from this workspace: it waits for its answer in the terminal that started it"
            : "this run is not waiting for approval";
      throw new HttpError(409, "failed", why);
    }
    job.answer(body.approve);
    // The run records the answer before it does anything else.
    for (let i = 0; i < 50; i += 1) {
      await new Promise((next) => setImmediate(next));
      const run = await record(opened, body.id);
      if (run.preview?.approval !== "pending" || run.outcome !== "running") return { ok: true as const, run: runSummary(run) };
    }
    return { ok: true as const, run: runSummary(await record(opened, body.id)) };
  });

  return {
    launchSync,
    wouldWrite: (runId) => dryDiffs.get(runId) ?? null,
    atWork: (projectId) => [...jobs].some((j) => j.projectId === projectId),
    stop: (runId) => jobOf(runId)?.stop.abort(),
    waiting: (runId) => jobOf(runId)?.answer != null,
    close: async () => {
      for (const job of jobs) job.stop.abort();
      await Promise.all([...jobs].map((j) => j.done));
    },
  };
}
