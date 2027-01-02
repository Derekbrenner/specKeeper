/**
 * The workspace's routes, kept in the URL fragment so every view and every
 * rule has a link that can be copied, and so the server only ever serves one
 * page. Pure: no DOM. Erasable TypeScript so Node can test it.
 *
 * The page as a whole (`AppRoute`):
 *
 *   #/                         the list of tracked projects
 *   #/add[?path=<folder>]      add a project
 *   #/p/<project id>/...       one project, at one of its routes below
 *
 * Inside a project (`Route`), each after `#/p/<project id>`. `formatRoute`
 * writes that prefix for the project in `setRouteProject`, so a link made
 * anywhere in a project's pages stays in that project and survives a reload:
 *
 *   /                          reader overview
 *   /start                     choose what to document and start it
 *   /doc/<doc>[/<rule>]       one document, optionally opening a rule
 *   /all[/<doc>[/<rule>]]     the whole project as one page
 *   /world                    the domain model: concepts, actors, invariants and who can cause what
 *   /concept/<slug>           one concept or actor of the domain model, by its slug
 *   /attention                needs attention
 *   /search?q=<words>         search results
 *   /inbox[?run=<run>]        the inbox, optionally only what one run produced
 *   /activity[?command=&outcome=&trigger=&before=<run>]   every run, filtered, from a run on back
 *   /activity/<run>           one run
 *   /plans                    the plans in plans/, newest first
 *   /plans/<name>             one plan, by its file's name
 *   /requirements[?status=&label=&origin=&document=&tag=<key>=<value>&untagged=<key>&text=&rule=<address>&do=implement]
 *                             the work list: by default what is not implemented; `status=all` for everything
 *   /requirements/board[?by=<tag key>&...]   counts per value of one tag, over every status by default
 *   /requirements/add[?document=<id>]        add a requirement
 *   /requirements/copy        copy the requirements into another folder
 *   /requirements/session     import a session
 *   /requirements/agent       connect an agent
 */

export type Route =
  | { readonly page: "reader"; readonly view: "overview" }
  | { readonly page: "reader"; readonly view: "doc"; readonly docKey: string; readonly ruleKey: string | null }
  | { readonly page: "reader"; readonly view: "all"; readonly docKey: string | null; readonly ruleKey: string | null }
  /** The domain model as a whole (ONT-01). */
  | { readonly page: "reader"; readonly view: "world" }
  /** One concept or actor of the domain model, by the slug its `Model` YAML gives it (ONT-02). */
  | { readonly page: "reader"; readonly view: "concept"; readonly slug: string }
  | { readonly page: "reader"; readonly view: "attention" }
  | { readonly page: "reader"; readonly view: "search"; readonly q: string }
  | { readonly page: "inbox"; readonly run: string | null }
  | { readonly page: "start" }
  /** One plan by name; null for the list. */
  | { readonly page: "plans"; readonly name: string | null }
  | RequirementsRoute
  | {
      readonly page: "activity";
      /** One run; null for the list, which the other fields filter. */
      readonly runId: string | null;
      readonly command: string | null;
      readonly outcome: string | null;
      readonly trigger: string | null;
      /** Only runs older than this one. */
      readonly before: string | null;
    };

export const REQUIREMENT_VIEWS = ["list", "board", "add", "copy", "session", "agent"] as const;

/** The work list and what is done from it. The filters are those of `speckeeper requirements`. */
export interface RequirementsRoute {
  readonly page: "requirements";
  readonly view: (typeof REQUIREMENT_VIEWS)[number];
  /** Status tags; empty for every status. */
  readonly status: readonly string[];
  readonly label: readonly string[];
  readonly origin: readonly string[];
  readonly document: readonly string[];
  /** `key=value` pairs. */
  readonly tags: readonly string[];
  /** Tag keys a rule must have no value of. */
  readonly untagged: readonly string[];
  readonly text: string;
  /** The requirement that is open, by address. */
  readonly rule: string | null;
  /** With `rule`: open straight into citing code. */
  readonly implement: boolean;
  /** The board's tag key; null for the default. */
  readonly by: string | null;
}

export type ActivityRoute = Extract<Route, { page: "activity" }>;

export const OVERVIEW: Route = { page: "reader", view: "overview" };
export const WORLD: Route = { page: "reader", view: "world" };
/** The page of a concept or an actor: where a mention of it in a rule leads. */
export const conceptRoute = (slug: string): Route => ({ page: "reader", view: "concept", slug });
export const PLANS: Route = { page: "plans", name: null };
export const START: Route = { page: "start" };
export const INBOX: Route = { page: "inbox", run: null };
export const ACTIVITY: ActivityRoute = { page: "activity", runId: null, command: null, outcome: null, trigger: null, before: null };

/** The work list as it opens: what is not implemented yet. */
export const REQUIREMENTS: RequirementsRoute = { page: "requirements", view: "list", status: ["unimplemented"], label: [], origin: [], document: [], tags: [], untagged: [], text: "", rule: null, implement: false, by: null };
/** Every requirement, whatever its status. */
export const ALL_REQUIREMENTS: RequirementsRoute = { ...REQUIREMENTS, status: [] };
export const BOARD: RequirementsRoute = { ...ALL_REQUIREMENTS, view: "board" };
export const requirementRoute = (address: string, implement = false): RequirementsRoute => ({ ...ALL_REQUIREMENTS, rule: address, implement });

/** One run's page. */
export const runRoute = (runId: string): Route => ({ ...ACTIVITY, runId });

function decode(part: string | undefined): string | null {
  if (part === undefined || part === "") return null;
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#/, "");
  const q = raw.indexOf("?");
  const path = q < 0 ? raw : raw.slice(0, q);
  const query = new URLSearchParams(q < 0 ? "" : raw.slice(q + 1));
  const parts = path.split("/").filter((p) => p !== "");
  switch (parts[0]) {
    case "doc": {
      const docKey = decode(parts[1]);
      return docKey === null ? OVERVIEW : { page: "reader", view: "doc", docKey, ruleKey: decode(parts[2]) };
    }
    case "all": {
      const docKey = decode(parts[1]);
      return { page: "reader", view: "all", docKey, ruleKey: docKey === null ? null : decode(parts[2]) };
    }
    case "attention":
      return { page: "reader", view: "attention" };
    case "world":
      return WORLD;
    case "concept": {
      const slug = decode(parts[1]);
      return slug === null ? WORLD : conceptRoute(slug);
    }
    case "search":
      return { page: "reader", view: "search", q: query.get("q") ?? "" };
    case "start":
      return START;
    case "plans":
      return { page: "plans", name: decode(parts[1]) };
    case "requirements": {
      const view = REQUIREMENT_VIEWS.find((v) => v === parts[1]) ?? "list";
      const list = (key: string): string[] => query.getAll(key).flatMap((v) => v.split(",")).map((v) => v.trim()).filter((v) => v !== "");
      // `verified` is what `test-named` was called before: an old link still works (REQ-11).
      const status = [...new Set(list("status").map((s) => (s === "verified" ? "test-named" : s)))];
      return {
        page: "requirements",
        view,
        status: status.includes("all") ? [] : status.length > 0 ? status : view === "list" ? ["unimplemented"] : [],
        label: list("label"),
        origin: list("origin"),
        document: list("document"),
        tags: query.getAll("tag").filter((t) => t.includes("=")),
        untagged: list("untagged"),
        text: query.get("text") ?? "",
        rule: query.get("rule") || null,
        implement: query.get("do") === "implement" && query.get("rule") !== null,
        by: query.get("by") || null,
      };
    }
    case "inbox":
      return { page: "inbox", run: query.get("run") || null };
    case "activity": {
      const runId = decode(parts[1]);
      if (runId !== null) return { ...ACTIVITY, runId };
      return { ...ACTIVITY, command: query.get("command") || null, outcome: query.get("outcome") || null, trigger: query.get("trigger") || null, before: query.get("before") || null };
    }
    default:
      return OVERVIEW;
  }
}

/** The page as a whole: the project list, adding a project, or one project at a route of its own. */
export type AppRoute =
  | { readonly at: "projects" }
  | { readonly at: "add"; readonly path: string | null }
  | { readonly at: "project"; readonly project: string; readonly route: Route };

export const PROJECTS: AppRoute = { at: "projects" };
export const ADD: AppRoute = { at: "add", path: null };

const PROJECT_ID = /^[a-z0-9]{8,32}$/;

/** Anything that is not a project's route or the add page opens the project list. */
export function parseAppRoute(hash: string): AppRoute {
  const raw = hash.replace(/^#/, "");
  const m = /^\/p\/([^/?]+)(\/.*|\?.*)?$/.exec(raw);
  if (m) return PROJECT_ID.test(m[1]!) ? { at: "project", project: m[1]!, route: parseRoute(`#${m[2] ?? "/"}`) } : PROJECTS;
  if (/^\/add(?:[/?]|$)/.test(raw)) {
    const q = raw.indexOf("?");
    return { at: "add", path: q < 0 ? null : new URLSearchParams(raw.slice(q + 1)).get("path") || null };
  }
  return PROJECTS;
}

export function formatAppRoute(route: AppRoute): string {
  if (route.at === "projects") return "#/";
  if (route.at === "add") return route.path === null ? "#/add" : `#/add?path=${encodeURIComponent(route.path)}`;
  return `#/p/${route.project}${formatInner(route.route).slice(1)}`;
}

/** A project's page, by default its overview. */
export const projectHref = (project: string, route: Route = OVERVIEW): string => formatAppRoute({ at: "project", project, route });

let routeProject: string | null = null;

/** The project whose pages are being drawn: `formatRoute` writes links into it. Null outside a project. */
export function setRouteProject(project: string | null): void {
  routeProject = project;
}

/** A route of the current project as a fragment, e.g. `#/p/<id>/inbox`. */
export function formatRoute(route: Route): string {
  return routeProject === null ? formatInner(route) : projectHref(routeProject, route);
}

function formatInner(route: Route): string {
  if (route.page === "start") return "#/start";
  if (route.page === "plans") return route.name === null ? "#/plans" : `#/plans/${encodeURIComponent(route.name)}`;
  if (route.page === "requirements") {
    const query = new URLSearchParams();
    const byDefault = route.view === "list" ? "unimplemented" : "";
    if (route.status.join(",") !== byDefault) query.set("status", route.status.length === 0 ? "all" : route.status.join(","));
    for (const key of ["label", "origin", "document", "untagged"] as const) if (route[key].length > 0) query.set(key, route[key].join(","));
    for (const tag of route.tags) query.append("tag", tag);
    if (route.text !== "") query.set("text", route.text);
    if (route.rule !== null) query.set("rule", route.rule);
    if (route.rule !== null && route.implement) query.set("do", "implement");
    if (route.by !== null) query.set("by", route.by);
    return `#/requirements${route.view === "list" ? "" : `/${route.view}`}${query.size === 0 ? "" : `?${query.toString()}`}`;
  }
  if (route.page === "inbox") return route.run === null ? "#/inbox" : `#/inbox?run=${encodeURIComponent(route.run)}`;
  if (route.page === "activity") {
    if (route.runId !== null) return `#/activity/${encodeURIComponent(route.runId)}`;
    const query = new URLSearchParams();
    for (const key of ["command", "outcome", "trigger", "before"] as const) if (route[key] !== null) query.set(key, route[key]);
    return query.size === 0 ? "#/activity" : `#/activity?${query.toString()}`;
  }
  switch (route.view) {
    case "overview":
      return "#/";
    case "doc":
      return `#/doc/${encodeURIComponent(route.docKey)}${route.ruleKey !== null ? `/${encodeURIComponent(route.ruleKey)}` : ""}`;
    case "all":
      return route.docKey === null
        ? "#/all"
        : `#/all/${encodeURIComponent(route.docKey)}${route.ruleKey !== null ? `/${encodeURIComponent(route.ruleKey)}` : ""}`;
    case "attention":
      return "#/attention";
    case "world":
      return "#/world";
    case "concept":
      return `#/concept/${encodeURIComponent(route.slug)}`;
    case "search":
      return route.q === "" ? "#/search" : `#/search?q=${encodeURIComponent(route.q)}`;
  }
}

/** Where a rule or document opens: inside the combined view when that is where the reader is. */
export function targetRoute(combined: boolean, docKey: string, ruleKey: string | null): Route {
  return combined ? { page: "reader", view: "all", docKey, ruleKey } : { page: "reader", view: "doc", docKey, ruleKey };
}

/** What the link `serve` opens carries in its fragment: `#token=<secret>` or `#token=<secret>&project=<id>`; null for anything else. */
export function launchLink(hash: string): { readonly token: string; readonly project: string | null } | null {
  const m = /^#token=([A-Za-z0-9_-]+)(?:&project=([a-z0-9]{8,32}))?$/.exec(hash);
  return m ? { token: m[1]!, project: m[2] ?? null } : null;
}

/** The launch secret from a fragment such as `#token=abc`, or null. */
export function launchToken(hash: string): string | null {
  return launchLink(hash)?.token ?? null;
}
