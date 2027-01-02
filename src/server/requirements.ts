/**
 * Requirements in the workspace: the list `speckeeper requirements` prints,
 * and the actions behind `add`, `implement`, `tag` and `copy`. Thin on
 * purpose (UI-01): every list is `loadRequirements`'s, read from the working
 * tree for each request, and every action is the function its CLI command and
 * its MCP tool call, through the same validation and the same safe write. A
 * person here and an agent there see the same list and can do the same things.
 *
 * A path that comes from the page (a file to cite) is checked as a citation
 * is: inside the project, not excluded in project.toml, not ignored by Git and
 * not SpecKeeper's own state. Nothing here calls a model.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { execFile } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { LAUNCHER, shellWord } from "./static.ts";
import { activeRules, loadSpecSet } from "../documents/index.ts";
import { fileStates, matchedByIgnore, openRepository, runGit } from "../git/index.ts";
import { TOOLS } from "../mcp/index.ts";
import { surveyFiles } from "../pipeline/index.ts";
import { ConfigError, DEFAULT_EXCLUDE, STATE_DIR, isExcluded, relativePathProblem } from "../project/index.ts";
import type { Project } from "../project/index.ts";
import {
  addRequirement,
  checkCitations,
  clearImplementation,
  copyRequirements,
  groupRequirements,
  loadRequirement,
  loadRequirements,
  markImplemented,
  markUncited,
  readWorkingTree,
  statusPhrase,
  tagFilters,
  tagRules,
} from "../requirements/index.ts";
import type { CopyReport, ImplementReport, RequirementsFilter } from "../requirements/index.ts";
import { listRuns } from "../runs/index.ts";
import { LockHeldError } from "../write/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { HttpError, mutation, read, scoped } from "./app.ts";
import { currentProject, statusInfo } from "./extras.ts";
import { cleanPath } from "../projects/track.ts";
import type { ChosenFolder, ProjectHost } from "./projects.ts";
import { API } from "./shared/api.ts";
import {
  AddRequirementRequestSchema,
  AddRequirementResponseSchema,
  AgentAccessResponseSchema,
  CheckCitationsRequestSchema,
  CheckCitationsResponseSchema,
  ChooseFileResponseSchema,
  ClearImplementationRequestSchema,
  CopyRequestSchema,
  CopyResponseSchema,
  FileListResponseSchema,
  FileResponseSchema,
  ImplementRequestSchema,
  ImplementResponseSchema,
  MarkUncitedRequestSchema,
  MarkUncitedResponseSchema,
  RequirementResponseSchema,
  RequirementsResponseSchema,
  TagRequestSchema,
  TagResponseSchema,
} from "./shared/model.ts";
import type { ActionRun, AgentAccessResponse, CopyResponse, FileResponse, ImplementResponse, RequirementResponse, RequirementsResponse, Undo } from "./shared/model.ts";
import { z } from "zod";

/** Opens the system's file dialog and resolves with what the person chose. Never rejects. */
export type ChooseFile = (signal: AbortSignal) => Promise<ChosenFolder>;

/** The most of one file that is sent to the page for choosing lines. */
export const MAX_FILE_LINES = 5000;
export const MAX_FILE_LINE_LENGTH = 2000;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_FILE_LIST = 200;
export const MAX_FILE_LIST = 2000;

const FILE_PROMPT = "Choose a session export to import with SpecKeeper";

/** The file dialog of macOS, as `systemFolderDialog` is for folders. Elsewhere there is none, and the path is typed. */
export function systemFileDialog(platform: NodeJS.Platform = process.platform): ChooseFile | null {
  if (platform !== "darwin") return null;
  let open: ChildProcess | null = null;
  return (signal) =>
    new Promise<ChosenFolder>((done) => {
      if (open !== null) return done({ result: "failed", path: null, message: "A file dialog is already open. Look for it behind this window." });
      const child = execFile(
        "/usr/bin/osascript",
        ["-e", "tell me to activate", "-e", `POSIX path of (choose file with prompt ${JSON.stringify(FILE_PROMPT)})`],
        { encoding: "utf8", timeout: 10 * 60_000 },
        (error, stdout, stderr) => {
          open = null;
          signal.removeEventListener("abort", stop);
          const path = stdout.replace(/\r?\n$/, "");
          if (!error && isAbsolute(path)) return done({ result: "chosen", path, message: null });
          if (/-128\b/.test(stderr) || signal.aborted) return done({ result: "cancelled", path: null, message: null });
          done({ result: "failed", path: null, message: `The file dialog could not be opened: ${(stderr || error?.message || "no answer").trim().slice(0, 300)}. Type the path instead.` });
        },
      );
      open = child;
      const stop = (): void => void child.kill();
      signal.addEventListener("abort", stop, { once: true });
    });
}

const list = (value: unknown): string[] => {
  const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return values.flatMap((v) => (typeof v === "string" ? v.split(",") : [])).map((v) => v.trim()).filter((v) => v !== "");
};
/** Repeated, not split at commas: a tag value may hold one. */
const each = (value: unknown): string[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]).filter((v): v is string => typeof v === "string" && v !== "");
const one = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const KEY = /^[a-z][a-z0-9_-]{0,99}$/;

/** The filter a request's query names, as `speckeeper requirements` reads its flags. */
export function filterFromQuery(query: Record<string, unknown>): { filter: RequirementsFilter; groupBy: string | null } {
  const bad = (what: string): never => {
    throw new HttpError(400, "invalid-request", what);
  };
  const label = list(query["label"]);
  for (const l of label) if (!["confirmed", "observed", "disputed"].includes(l)) bad(`unknown label "${l.slice(0, 40)}"`);
  const pairs = each(query["tag"]).map((t): [string, string] => {
    const at = t.indexOf("=");
    if (at < 1 || !KEY.test(t.slice(0, at)) || at === t.length - 1 || t.length > 400) return bad("a tag filter is written <key>=<value>, such as feature=combat");
    return [t.slice(0, at), t.slice(at + 1)];
  });
  const untagged = list(query["untagged"]);
  for (const k of untagged) if (!KEY.test(k)) bad("untagged takes a tag name, such as feature");
  const groupBy = one(query["groupBy"]) ?? null;
  if (groupBy !== null && !KEY.test(groupBy)) bad("groupBy takes a tag name, such as feature");
  return {
    filter: {
      status: list(query["status"]).map((s) => s.slice(0, 100)),
      label,
      origin: list(query["origin"]).map((s) => s.slice(0, 100)),
      document: list(query["document"]).map((s) => s.slice(0, 200)),
      tags: tagFilters(pairs, untagged),
      text: one(query["text"])?.slice(0, 500) ?? null,
    },
    groupBy,
  };
}

/** Why a path from the page cannot be read as a file to cite; null when it can. The same refusals as `checkCitations`. */
async function pathProblem(project: Project, path: string): Promise<string | null> {
  const problem = relativePathProblem(path);
  if (problem !== null) return `${JSON.stringify(path.slice(0, 200))} ${problem}`;
  const checked = await checkCitations(project, [{ path, lines: [1, 1] }], []);
  const blocked = checked.problems.find((p) => p.kind === "path");
  return blocked ? blocked.reason : null;
}

/** The files of the project that may be cited: tracked or new, not ignored, not excluded, not SpecKeeper's own. Names only. */
async function citableFiles(project: Project): Promise<{ files: string[]; git: boolean }> {
  const repository = await openRepository(project.projectRoot);
  const exclude = project.configured ? project.exclude : DEFAULT_EXCLUDE;
  if (repository === null) return { files: [...(await surveyFiles({ projectRoot: project.projectRoot, specRoot: project.specRoot, exclude }, [])).files], git: false };
  const listed = await runGit(project.projectRoot, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (listed === null || listed.code !== 0) throw new HttpError(409, "failed", `git could not list the project's files: ${listed?.stderr.trim() ?? "git is not installed"}`);
  const own = (p: string): boolean => p === STATE_DIR || p.startsWith(`${STATE_DIR}/`) || p === project.specRoot || p.startsWith(`${project.specRoot}/`);
  const candidates = [...new Set(listed.stdout.split("\0"))].filter((p) => p !== "" && relativePathProblem(p) === null && !own(p) && !isExcluded({ exclude }, p));
  // A file that is tracked and matched by .gitignore all the same is not read either (PRV-01).
  const ignored = await matchedByIgnore(repository, candidates);
  return { files: candidates.filter((p) => !ignored.has(p)).sort(), git: true };
}

function copyResponse(report: CopyReport, more: { exists: boolean; git: boolean; tracked: string | null; disputedInSource: number }): CopyResponse {
  return {
    ok: report.ok,
    outcome: report.outcome,
    message: report.message,
    source: report.source,
    destination: { ...report.destination, initFiles: [...report.destination.initFiles], exists: more.exists, git: more.git, tracked: more.tracked },
    documents: report.documents.map((d) => ({ ...d, rules: [...d.rules], wasObserved: [...d.wasObserved] })),
    held: [...report.held],
    replaced: [...report.replaced],
    disputedInSource: more.disputedInSource,
    filesWritten: report.write.outcome === "written" ? [...report.write.filesWritten] : [],
  };
}

const WHAT: Record<string, ActionRun["what"]> = { implement: "cited", "mcp.mark_implemented": "cited", tag: "tagged", "mcp.tag_requirements": "tagged" };

export function registerRequirements(app: FastifyInstance, host: ProjectHost, options: { readonly chooseFile: ChooseFile | null }): void {
  const fail = (e: unknown): never => {
    if (e instanceof HttpError) throw e;
    // Another command is writing, or project.toml is not usable: the person can do something about both.
    if (e instanceof LockHeldError || e instanceof ConfigError) throw new HttpError(409, "failed", e.message);
    throw e;
  };
  const projectOf = async (request: FastifyRequest): Promise<{ project: Project; opened: Awaited<ReturnType<ProjectHost["of"]>> }> => {
    const opened = await host.of(request);
    try {
      return { opened, project: await currentProject(opened.workspace.location) };
    } catch (e) {
      return fail(e);
    }
  };
  /** Runs an action on the request's project as it is on disk now, and has every page that shows it look again. */
  const act = async <T>(request: FastifyRequest, work: (project: Project, after: (summary: WriteSummary) => Promise<{ filesWritten: string[]; undo: Undo; revision: string }>) => Promise<T>): Promise<T> => {
    const { opened, project } = await projectOf(request);
    const { workspace } = opened;
    try {
      return await work(project, async (summary) => {
        const files = summary.outcome === "written" ? [...summary.filesWritten] : [];
        const repository = await openRepository(project.projectRoot);
        const states = repository ? await fileStates(repository, files) : null;
        const untracked = (path: string): boolean => states?.get(path) === "untracked";
        const undo: Undo = states === null ? { git: false, restorable: [], unrestorable: files } : { git: true, restorable: files.filter((f) => !untracked(f)), unrestorable: files.filter(untracked) };
        return { filesWritten: files, undo, revision: (await workspace.snapshot()).revision };
      });
    } catch (e) {
      return fail(e);
    } finally {
      workspace.refresh();
    }
  };

  // --- The list -----------------------------------------------------------------

  read(app, scoped(API.requirements), RequirementsResponseSchema, async (request): Promise<RequirementsResponse> => {
    const { opened, project } = await projectOf(request);
    const { filter, groupBy } = filterFromQuery(request.query as Record<string, unknown>);
    try {
      const [model, snapshot, repository] = await Promise.all([loadRequirements(project, { filter }), opened.workspace.snapshot(), openRepository(project.projectRoot)]);
      const links: RequirementsResponse["links"] = {};
      for (const r of model.requirements) {
        const document = snapshot.byKey.get(r.documentId);
        const rule = document?.rules.find((x) => x.address === r.address);
        if (document && rule) links[r.address] = { docKey: document.key, ruleKey: rule.key };
      }
      return {
        revision: snapshot.revision,
        // The model as `speckeeper requirements --json` prints it.
        model: JSON.parse(JSON.stringify(model)) as RequirementsResponse["model"],
        statuses: statusInfo(Object.keys(model.counts.status)),
        grouped: groupBy === null ? null : (JSON.parse(JSON.stringify(groupRequirements(model.requirements, groupBy, project.tagDimensions))) as RequirementsResponse["grouped"]),
        documents: snapshot.documents.filter((d) => d.id !== null && d.key === d.id && d.state === "ok").map((d) => ({ id: d.id!, key: d.key, title: d.title, path: d.path, writable: d.writable, rules: d.rules.length })),
        links,
        specRoot: project.specRoot,
        git: repository !== null,
      };
    } catch (e) {
      return fail(e);
    }
  });

  read(app, scoped(API.requirement), RequirementResponseSchema, async (request): Promise<RequirementResponse> => {
    const { opened, project } = await projectOf(request);
    const address = one((request.query as Record<string, unknown>)["address"]);
    if (address === undefined || address.length > 500) throw new HttpError(400, "invalid-request", "address is required");
    try {
      const [requirement, snapshot, repository, recent] = await Promise.all([
        loadRequirement(project, address),
        opened.workspace.snapshot(),
        openRepository(project.projectRoot),
        listRuns(opened.workspace.location, { limit: 500 }),
      ]);
      if (requirement === null) throw new HttpError(404, "not-found", `no rule in force has the address ${address.slice(0, 200)}`);
      const document = snapshot.byKey.get(requirement.documentId);
      const rule = document?.rules.find((x) => x.address === requirement.address) ?? null;
      // A run that cites code or tags changes no words, so the rule's own history does not hold it: its record names the rule it was asked about.
      const actions = recent.runs.flatMap((run): ActionRun[] => {
        const what = WHAT[run.command];
        if (what === undefined || !run.args.includes(requirement.address)) return [];
        return [{ runId: run.id, command: run.command, startedAt: run.startedAt, outcome: run.outcome, what: what === "cited" && run.args.includes("--clear") ? "cleared" : what }];
      });
      return {
        revision: snapshot.revision,
        requirement: JSON.parse(JSON.stringify(requirement)) as RequirementResponse["requirement"],
        phrase: statusPhrase(requirement.status, requirement.marked),
        rule,
        docKey: document?.key ?? null,
        docTitle: document?.title ?? null,
        actions,
        git: repository !== null,
      };
    } catch (e) {
      return fail(e);
    }
  });

  // --- Add, cite, clear, tag: the functions behind `add`, `implement` and `tag` --------

  // `yes` only stands in for the question the CLI asks when there is no Git to undo with; the page asks it first.
  mutation(app, scoped(API.addRequirement), { body: AddRequirementRequestSchema, response: AddRequirementResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const { acceptNoUndo, ...input } = body;
      const report = await addRequirement(project, input, { yes: acceptNoUndo === true });
      return { ok: report.ok, address: report.address, documentId: report.documentId, path: report.path, documentCreated: report.documentCreated, message: report.message, notes: [...report.notes], ...(await after(report.write)) };
    }),
  );

  mutation(app, scoped(API.checkCitations), { body: CheckCitationsRequestSchema, response: CheckCitationsResponseSchema }, async (body, request) => {
    const { project } = await projectOf(request);
    for (const { path } of [...body.code, ...body.tests]) {
      const problem = relativePathProblem(path);
      if (problem !== null) throw new HttpError(400, "invalid-request", `${JSON.stringify(path.slice(0, 200))} ${problem}`);
    }
    const checked = await checkCitations(project, body.code, body.tests);
    return { ok: checked.problems.length === 0, problems: checked.problems, commit: checked.commit };
  });

  const implemented = async (report: ImplementReport, written: { filesWritten: string[]; undo: Undo; revision: string }): Promise<ImplementResponse> => ({
    ok: report.ok,
    address: report.address,
    outcome: report.outcome,
    status: report.status,
    phrase: report.status === null ? null : statusPhrase(report.status),
    message: report.message,
    problems: [...report.problems],
    codeState: report.codeState,
    ...written,
  });

  mutation(app, scoped(API.implement), { body: ImplementRequestSchema, response: ImplementResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const { acceptNoUndo, ...input } = body;
      const report = await markImplemented(project, input, { yes: acceptNoUndo === true });
      return implemented(report, await after(report.write));
    }),
  );

  mutation(app, scoped(API.clearImplementation), { body: ClearImplementationRequestSchema, response: ImplementResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const { acceptNoUndo, ...input } = body;
      const report = await clearImplementation(project, input, { yes: acceptNoUndo === true });
      return implemented(report, await after(report.write));
    }),
  );

  // Implemented on the person's word, with no citation, for one rule, a document or everything the list shows; and back.
  mutation(app, scoped(API.markUncited), { body: MarkUncitedRequestSchema, response: MarkUncitedResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const { acceptNoUndo, filter: given = {}, ...input } = body;
      const { filter } = filterFromQuery(given);
      const report = await markUncited(project, input, filter, { yes: acceptNoUndo === true });
      return { ok: report.ok, outcome: report.outcome, changed: [...report.changed], skipped: report.skipped.map((s) => ({ ...s })), message: report.message, ...(await after(report.write)) };
    }),
  );

  mutation(app, scoped(API.tagRequirements), { body: TagRequestSchema, response: TagResponseSchema }, (body, request) =>
    act(request, async (project, after) => {
      const { acceptNoUndo, ...input } = body;
      const report = await tagRules(project, input, { yes: acceptNoUndo === true });
      return {
        ok: report.ok,
        results: report.results.map((r) => ({ ...r, tags: Object.fromEntries(Object.entries(r.tags).map(([k, v]) => [k, [...v]])) })),
        message: report.message,
        notes: [...report.notes],
        ...(await after(report.write)),
      };
    }),
  );

  // --- Files to cite ---------------------------------------------------------------

  read(app, scoped(API.files), FileListResponseSchema, async (request) => {
    const { project } = await projectOf(request);
    const query = request.query as Record<string, unknown>;
    const limitText = one(query["limit"]);
    if (limitText !== undefined && !/^\d{1,4}$/.test(limitText)) throw new HttpError(400, "invalid-request", "limit must be a number");
    const limit = Math.min(MAX_FILE_LIST, Math.max(1, limitText === undefined ? DEFAULT_FILE_LIST : Number(limitText)));
    const words = (one(query["q"]) ?? "").slice(0, 200).toLowerCase().split(/\s+/).filter((w) => w !== "");
    const { files, git } = await citableFiles(project);
    const matched = files.filter((f) => words.every((w) => f.toLowerCase().includes(w)));
    // A match in the file's own name comes before one in a folder's.
    const named = (f: string): boolean => words.length > 0 && words.every((w) => f.slice(f.lastIndexOf("/") + 1).toLowerCase().includes(w));
    const ordered = [...matched.filter(named), ...matched.filter((f) => !named(f))];
    return { files: ordered.slice(0, limit), total: matched.length, git };
  });

  read(app, scoped(API.file), FileResponseSchema, async (request): Promise<FileResponse> => {
    const { project } = await projectOf(request);
    const path = one((request.query as Record<string, unknown>)["path"]);
    if (path === undefined || path.length > 1000) throw new HttpError(400, "invalid-request", "path is required");
    const problem = await pathProblem(project, path);
    if (problem !== null) throw new HttpError(/does not exist/.test(problem) ? 404 : 400, /does not exist/.test(problem) ? "not-found" : "invalid-request", problem);
    const file = (await readWorkingTree(project, [path]))(path);
    if (!file.ok) throw new HttpError(400, "invalid-request", file.reason === "excluded" ? `${path} is excluded or ignored and is not read` : `${path} does not exist in the project`);
    if (Buffer.byteLength(file.text) > MAX_FILE_BYTES) throw new HttpError(400, "invalid-request", `${path} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB; cite it with \`speckeeper implement\``);
    const all = file.text.replace(/\r\n?/g, "\n").split("\n");
    if (all.at(-1) === "") all.pop();
    const lines = all.slice(0, MAX_FILE_LINES).map((l) => (l.length > MAX_FILE_LINE_LENGTH ? l.slice(0, MAX_FILE_LINE_LENGTH) : l));
    const repository = await openRepository(project.projectRoot);
    return {
      path,
      lines,
      total: all.length,
      truncated: all.length > MAX_FILE_LINES || all.some((l) => l.length > MAX_FILE_LINE_LENGTH),
      state: repository ? ((await fileStates(repository, [path])).get(path) ?? null) : null,
    };
  });

  // --- Copy to another folder ------------------------------------------------------

  const copy = async (request: FastifyRequest, body: z.infer<typeof CopyRequestSchema>, dryRun: boolean): Promise<CopyResponse> => {
    const { project } = await projectOf(request);
    const to = cleanPath(body.to);
    if (!isAbsolute(to)) throw new HttpError(400, "invalid-request", "give the destination folder's full path, starting with / or ~/");
    const given = resolve(to);
    try {
      const set = await loadSpecSet(project);
      const disputedInSource = set.documents.reduce((n, d) => n + activeRules(d).filter((r) => r.label === "disputed").length, 0);
      const report = await copyRequirements(project, { to: given, disputed: body.disputed ?? "hold" }, { dryRun, yes: body.acceptNoUndo === true });
      const exists = existsSync(given) && statSync(given).isDirectory();
      let nearest = given;
      while (!existsSync(nearest) && dirname(nearest) !== nearest) nearest = dirname(nearest);
      const git = (await openRepository(nearest).catch(() => null)) !== null;
      let real = given;
      try {
        real = realpathSync(given);
      } catch {
        // Not there yet.
      }
      const tracked = host.entries().find((p) => p.path === real || p.path === given)?.id ?? null;
      return copyResponse(report, { exists, git, tracked, disputedInSource });
    } catch (e) {
      return fail(e);
    }
  };
  mutation(app, scoped(API.copyPreview), { body: CopyRequestSchema, response: CopyResponseSchema }, (body, request) => copy(request, body, true));
  mutation(app, scoped(API.copy), { body: CopyRequestSchema, response: CopyResponseSchema }, async (body, request) => {
    try {
      return await copy(request, body, false);
    } finally {
      // The destination may be a tracked project with a page open on it.
      for (const entry of host.entries()) void host.open(entry.id).then((o) => o.workspace.refresh(), () => undefined);
    }
  });

  // --- Choosing a file on this machine ---------------------------------------------

  mutation(app, API.chooseFile, { body: z.strictObject({}), response: ChooseFileResponseSchema }, async (_body, request) => {
    if (options.chooseFile === null) {
      return { ok: true as const, result: "unsupported" as const, path: null, message: "This system has no file dialog the workspace can open. Type or paste the file's path." };
    }
    const gone = new AbortController();
    const onClose = (): void => gone.abort();
    request.raw.socket?.once("close", onClose);
    try {
      return { ok: true as const, ...(await options.chooseFile(gone.signal)) };
    } finally {
      request.raw.socket?.off("close", onClose);
    }
  });

  // --- Agent access ----------------------------------------------------------------

  read(app, scoped(API.agentAccess), AgentAccessResponseSchema, async (request): Promise<AgentAccessResponse> => {
    const opened = await host.of(request);
    const projectDir = opened.entry.path;
    const bin = BIN;
    const quote = shellWord;
    // One server serves every tracked project: its default is the project of the folder the session is in,
    // or the one named with --project. Registered once for the user, it works in every folder.
    const args = [bin, "mcp"];
    const projectArgs = ["--project", projectDir];
    const runs = (await listRuns(opened.workspace.location, { limit: 500 })).runs.filter((r) => r.command.startsWith("mcp.")).slice(0, 20);
    return {
      userCommand: `claude mcp add --scope user speckeeper -- node ${args.map(quote).join(" ")}`,
      command: `claude mcp add speckeeper -- node ${[...args, ...projectArgs].map(quote).join(" ")}`,
      server: { command: "node", args, projectArgs },
      projectDir,
      problem: existsSync(bin) ? null : `${bin} is not there: this server was not started from a SpecKeeper checkout with its bin/ folder`,
      tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, writes: !t.annotations.readOnlyHint })),
      cannot: [...CANNOT],
      runs,
    };
  });
}

/** `bin/speckeeper.js` of the package this server runs from. */
const BIN = LAUNCHER;

/** What no tool of the MCP server does. Each line is true of src/mcp/tools.ts and the actions it calls. */
const CANNOT = [
  "No tool calls a model or sends code anywhere: they read the spec and evidence files and write to them.",
  "No tool runs code, tests or shell commands. A named test is looked for by name in its file and never run, so \"test-named\" means \"implemented, test created (not run)\".",
  "No tool commits, stages or changes Git state, and none edits your code: they write only spec files and .speckeeper/evidence/.",
  "No tool confirms, rejects or rewords a rule, or settles a dispute. Those decisions stay with you, here or in a terminal.",
  "No tool marks an observed or a disputed rule implemented, and none records a citation whose file, lines or quote do not hold.",
  "No tool reads a file that project.toml excludes or Git ignores, and none returns the text of an imported session.",
] as const;
