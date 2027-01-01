/**
 * Names the server and the browser must agree on: routes and headers.
 * Browser-safe: imports nothing.
 */

/** The most runs one `GET /api/runs` answers with, and how many it gives when `limit` is left out. */
export const MAX_RUN_PAGE = 200;
export const DEFAULT_RUN_PAGE = 50;

export const API = {
  // --- The server itself ------------------------------------------------------
  /** GET: the session of a signed-in page. POST {token}: exchange the launch secret for a session cookie. */
  session: "/api/session",
  /** GET: the tracked projects, each with what the project list shows of it. */
  projects: "/api/projects",
  /** POST {}: open the system's folder dialog on this machine and answer with the folder chosen. */
  chooseFolder: "/api/projects/choose-folder",
  /** POST {path}: whether a folder can be tracked, and what tracking it would write. Writes nothing. */
  inspectProject: "/api/projects/inspect",
  /** POST {path}: set the folder up (`speckeeper init`) and track it. */
  addProject: "/api/projects/add",
  /** POST {id}: stop tracking a project. Its files are left alone. */
  removeProject: "/api/projects/remove",
  /** POST: a mutation that changes nothing. Exercises the mutation guard. */
  noop: "/api/mutations/noop",
  /** POST {}: open the system's file dialog on this machine and answer with the file chosen. Reads nothing. */
  chooseFile: "/api/choose-file",

  // --- One project ------------------------------------------------------------
  // Every route below is served per tracked project, under `/api/p/<project id>`:
  // `projectApi(id, API.inbox)` is `/api/p/<id>/inbox`. None is served without one.
  /** GET: project summary. */
  project: "/api/project",
  /** POST {}: open the system's terminal in the project's folder, on this machine. Runs no command in it. */
  openTerminal: "/api/open-terminal",
  /** GET: every document, reading order. */
  documents: "/api/documents",
  /** GET ?key=: one document. */
  document: "/api/document",
  /** GET: the domain model as the World view draws it: concepts, actors, transitions, lifecycles and the actor-by-transition matrix. */
  domain: "/api/domain",
  /** GET ?q=&labels=&limit=: search rules. */
  search: "/api/search",
  /** GET: server-sent events of this project. */
  events: "/api/events",
  /** GET: what awaits a decision; `review` in it is what `status --json` prints. */
  inbox: "/api/inbox",
  /** POST {targets}: confirm rules, or a document's observed rules. */
  confirm: "/api/inbox/confirm",
  /** POST {address, expectText, text}: reword a rule and confirm it. */
  edit: "/api/inbox/edit",
  /** POST {address, reason?}: reject an observed rule. */
  reject: "/api/inbox/reject",
  /** POST {address, expectText, resolution}: settle a dispute as a regression, as intended, or dismiss it (`speckeeper resolve`). */
  resolve: "/api/inbox/resolve",
  /** POST {address, path, name, reason, expect}: dismiss a finding about a test (`speckeeper recheck <address> --dismiss`). */
  dismissTestCheck: "/api/inbox/dismiss-test",
  /** GET ?address=: how each test a rule cites compares with it: still checks it, needs a recheck, was never checked. Asks no model and runs no test. */
  testChecks: "/api/test-checks",
  /** POST {mode}: set the review mode in project.toml. */
  reviewMode: "/api/review-mode",
  /** GET ?limit=&before=&command=&outcome=a,b&trigger=&document=&rule=: runs, newest first. */
  runs: "/api/runs",
  /** GET ?id=: one run with its diff. */
  run: "/api/run",
  /** GET ?address=: the runs that touched a rule. */
  ruleRuns: "/api/rule-runs",
  /** POST {id}: ask a running run to stop. */
  cancelRun: "/api/runs/cancel",
  /** GET: the survey and plan of `document` for the whole project: proposed documents and their files. Opens no file and asks no model. */
  plan: "/api/plan",
  /** POST {}: has a model map the folders of the plan into features, from their names and the README's headings alone (`speckeeper document --pick`). Answers when it has. */
  pickFolders: "/api/plan/pick",
  /** POST {}: `speckeeper init` in a tracked folder that has no project.toml yet. */
  setUp: "/api/set-up",
  /** POST StartRunRequest: start a command as a run. It waits for approval before anything is sent. */
  startRun: "/api/runs/start",
  /** POST {id, approve}: answer a run that waits for approval of what it would send. */
  approveRun: "/api/runs/approve",
  /** POST {id, acceptNoUndo?}: `speckeeper audit --undo`, for the audit of that run. Asks no model. */
  undoAudit: "/api/runs/undo-audit",
  /** GET: where sync stands: the last synced commit, how far HEAD is ahead, what is uncovered, what waits. Reads only. */
  syncStatus: "/api/sync",
  /**
   * GET: automatic sync of this project, and what turning it on would mean (what is sent, under which exclusions, on whose account).
   * POST AutomaticSyncRequest: turn it on (with the digest of what was shown), off, pause it, resume it, or change its limit.
   */
  automaticSync: "/api/automatic-sync",
  /**
   * GET ?status=a,b&label=&origin=&document=&text=&tag=<key>=<value>&untagged=<key>&groupBy=<key>: the requirements
   * model, as `speckeeper requirements --json` prints it for the same filters, read from the working tree now.
   */
  requirements: "/api/requirements",
  /** GET ?address=: one requirement in full, with its cited lines and the runs that touched it. */
  requirement: "/api/requirement",
  /** POST: `speckeeper add`. The rule arrives confirmed and not implemented. */
  addRequirement: "/api/requirements/add",
  /** POST {code, tests}: checks references as `implement` would, and records nothing. */
  checkCitations: "/api/requirements/check",
  /** POST {address, code?, tests?, note?}: `speckeeper implement`. Nothing is recorded unless every reference holds. */
  implement: "/api/requirements/implement",
  /** POST {address, note?}: `speckeeper implement <address> --clear`. */
  clearImplementation: "/api/requirements/clear",
  /** POST {implemented, targets?, all?, filter?}: `speckeeper implement ... --mark | --unmark`: implemented without a citation, and back. */
  markUncited: "/api/requirements/mark",
  /** POST {targets, set?, remove?, inherit?}: `speckeeper tag`. */
  tagRequirements: "/api/requirements/tag",
  /** GET: the plans in plans/, newest first, each with how many of its rules are implemented. `speckeeper plans --json` prints the same. */
  plans: "/api/plans",
  /** GET ?name=: one of them in full: its slices with their rules as the specification has them now, and its text. */
  planDetail: "/api/plan-detail",
  /** GET ?q=&limit=: the project's files that may be cited, by name. Opens no file. */
  files: "/api/files",
  /** GET ?path=: the lines of one file that may be cited, as it is in the working tree. */
  file: "/api/file",
  /** POST {to, disputed}: what `speckeeper copy --dry-run` reports. Writes nothing anywhere. */
  copyPreview: "/api/copy/preview",
  /** POST {to, disputed, acceptNoUndo?}: `speckeeper copy`. */
  copy: "/api/copy",
  /** POST {file, commit?, ...}: `speckeeper session`, up to the question whether what it previewed may be sent. */
  importSession: "/api/session/import",
  /** POST {id, approve}: answers that question and waits for the run to end. The answer is the only place its result is given. */
  answerSession: "/api/session/answer",
  /** GET: how to connect a coding agent to this project's MCP server, what its tools do, and the runs made through it. */
  agentAccess: "/api/agent-access",
} as const;

/** The routes that belong to the server and not to one project. Every other route of `API` is per project. */
export const GLOBAL_ROUTES: ReadonlySet<string> = new Set([API.session, API.projects, API.chooseFolder, API.inspectProject, API.addProject, API.removeProject, API.noop, API.chooseFile]);

/** Where the routes of one project are: `/api/p/<project id>/...`. */
export const PROJECT_API_PREFIX = "/api/p/";

/** A project's route: `projectApi("ab12cd34ef56", "/api/inbox?x=1")` is `/api/p/ab12cd34ef56/inbox?x=1`. */
export function projectApi(projectId: string, route: string): string {
  return `${PROJECT_API_PREFIX}${encodeURIComponent(projectId)}${route.slice("/api".length)}`;
}

/** Every mutation carries the session's CSRF token in this header. */
export const CSRF_HEADER = "x-speckeeper-csrf";

/**
 * The link `serve` opens carries the secret in its fragment, and after it the
 * project to open, if any: `/#token=<secret>` or `/#token=<secret>&project=<id>`.
 */
export const TOKEN_FRAGMENT = "token";
export const PROJECT_FRAGMENT = "project";
