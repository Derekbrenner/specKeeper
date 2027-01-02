/**
 * The workspace's HTTP application: a thin layer over the functions the CLI
 * calls. The server serves the projects of the registry (projects.ts). A few
 * routes are the server's own: the session and the project list. Every other
 * route belongs to one project and is served under `/api/p/<project id>/`;
 * it answers from that project's snapshot and validates what it sends against
 * the shared wire model. Reading never writes. The inbox's decisions
 * (inbox.ts) write through the functions behind `confirm`, `reject` and
 * `review` and `resolve`; only a run started in start.ts calls a model, after
 * approval, or under the standing consent of automatic sync (automatic.ts) or
 * of upkeep (upkeep.ts), which also commits and pushes.
 *
 * Adding a route of a project:
 *   read(app, scoped("/api/thing"), ThingSchema, async (request) => { const { workspace } = await host.of(request); ... })
 *   mutation(app, scoped("/api/thing/confirm"), { body: BodySchema, response: ResultSchema }, async (body, request) => result)
 * Both are guarded by `guard` (security.ts) before the handler runs. A route
 * that changes something must be registered with `mutation`; registering one
 * any other way throws when the server starts. `host.of(request)` is the only
 * way from a request to a folder: it fails for anything but a tracked project.
 */
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ClaudeConnector } from "../connect/index.ts";
import type { RepositoryCreator } from "../repository/index.ts";
import { createAutomaticSync } from "./automatic.ts";
import type { AutomaticController } from "./automatic.ts";
import { registerInbox } from "./inbox.ts";
import { ProjectHost, registerProjects, systemFolderDialog, systemTerminal, writeEvent } from "./projects.ts";
import type { ChooseFolder, OpenTerminal } from "./projects.ts";
import { registerPlans } from "./plans.ts";
import { registerRequirements, systemFileDialog } from "./requirements.ts";
import type { ChooseFile } from "./requirements.ts";
import { registerRuns } from "./runs.ts";
import { registerStart } from "./start.ts";
import { registerSync } from "./sync.ts";
import { DEFAULT_SEARCH_LIMIT, search } from "./search.ts";
import { canonicalRedirect, Refusal, SECURITY_HEADERS, guard, isMutation, requestPort, safeEqual, sessionCookie } from "./security.ts";
import type { Security } from "./security.ts";
import { API, PROJECT_API_PREFIX } from "./shared/api.ts";
import {
  DocumentListSchema,
  DocumentResponseSchema,
  DomainResponseSchema,
  NoopResponseSchema,
  ProjectSummarySchema,
  RULE_LABELS,
  SearchResponseSchema,
  SessionRequestSchema,
  SessionSchema,
} from "./shared/model.ts";
import type { ApiError, Capabilities, RuleLabel, Session } from "./shared/model.ts";
import { serveStatic } from "./static.ts";
import { DEFAULT_UPKEEP_INTERVAL_MS, createUpkeep, registerUpkeep } from "./upkeep.ts";
import type { UpkeepController } from "./upkeep.ts";

export const VERSION = "0.7.0";

/** What this build of the server can do. Later steps turn these on as they land. */
export const CAPABILITIES: Capabilities = {
  reader: true,
  evidence: true,
  inbox: true,
  activity: true,
  runs: true,
  startRuns: true,
  automaticSync: true,
};

export interface AppOptions {
  /** The tracked projects. The app closes it when it closes. */
  readonly host: ProjectHost;
  readonly security: Security;
  /** Directory of the built web app; null serves the API alone. */
  readonly webRoot: string | null;
  /** The project `serve` was started in, for the page to open first. */
  readonly launchProject?: string | null;
  /** The environment runs started here get: where the model's settings and `SPECKEEPER_REPLAY` are read from. Default `process.env`. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** Opens the folder dialog. Default: the system's, where there is one. Null: there is none. */
  readonly chooseFolder?: ChooseFolder | null;
  /** Opens a terminal in a project's folder. Default: the system's, where there is one. Null: there is none. */
  readonly openTerminal?: OpenTerminal | null;
  /** Connects Claude Code when a project is added. Default null: the user's setup is neither looked at nor changed. */
  readonly claudeCode?: ClaudeConnector | null;
  /** Makes a folder without Git a repository when its project is added. Default null: none is made and GitHub is not asked. */
  readonly repositories?: RepositoryCreator | null;
  /** Opens the file dialog, for choosing a session export. Default: the system's, where there is one. Null: there is none. */
  readonly chooseFile?: ChooseFile | null;
  /**
   * Automatic sync's clock (UI-09). `intervalMs`: how often HEAD is looked at;
   * null or left out, there is no timer and `app.automaticSync.tick()` is the
   * only look, which is how tests drive it. `now` replaces the clock. Upkeep
   * goes by the same clock, at an interval of its own (upkeep.ts), and with
   * no timer here it has none either: `app.upkeep.tick()`.
   */
  readonly automatic?: { readonly intervalMs?: number | null; readonly now?: () => Date } | undefined;
}

/** A project's route as Fastify registers it: `/api/inbox` is `/api/p/:project/inbox`. */
export function scoped(route: string): string {
  return `${PROJECT_API_PREFIX}:project${route.slice("/api".length)}`;
}

/** An error a handler throws to answer with a status and an `ApiError` body. */
export class HttpError extends Error {
  readonly status: number;
  readonly kind: ApiError["error"]["kind"];
  constructor(status: number, kind: ApiError["error"]["kind"], message: string) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

function apiError(kind: ApiError["error"]["kind"], message: string): ApiError {
  return { ok: false, error: { kind, message } };
}

declare module "fastify" {
  interface FastifyInstance {
    /** Automatic sync of the tracked projects: `tick()` looks once. */
    automaticSync: AutomaticController;
    /** Upkeep of the tracked projects: `tick()` looks once. */
    upkeep: UpkeepController;
  }
  interface FastifyContextConfig {
    /** Set by `mutation` and by the login route; see the `onRoute` check. */
    guardedMutation?: boolean;
    login?: boolean;
  }
}

/** Registers a GET route whose answer is validated against `schema`. */
export function read<S extends z.ZodType>(
  app: FastifyInstance,
  url: string,
  schema: S,
  handler: (request: FastifyRequest) => Promise<z.input<S>>,
): void {
  app.get(url, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return schema.parse(await handler(request));
  });
}

/**
 * Registers a route that changes something. It is the only way to register
 * one: the session, origin and CSRF checks of `guard` have passed before
 * `handler` runs, the body has been validated against `body`, and the answer
 * is validated against `response`.
 */
export function mutation<B extends z.ZodType, R extends z.ZodType>(
  app: FastifyInstance,
  url: string,
  schemas: { readonly body: B; readonly response: R },
  handler: (body: z.output<B>, request: FastifyRequest) => Promise<z.input<R>>,
): void {
  app.post(url, { config: { guardedMutation: true } }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = schemas.body.safeParse(request.body);
    if (!body.success) throw new HttpError(400, "invalid-request", "the request body is not what this route takes");
    return schemas.response.parse(await handler(body.data, request));
  });
}

function parseLabels(value: unknown): RuleLabel[] {
  if (typeof value !== "string" || value === "") return [];
  const labels: RuleLabel[] = [];
  for (const part of value.split(",")) {
    if (!(RULE_LABELS as readonly string[]).includes(part)) {
      throw new HttpError(400, "invalid-request", `unknown label "${part}"`);
    }
    labels.push(part as RuleLabel);
  }
  return labels;
}

export function buildApp(options: AppOptions): FastifyInstance {
  const { host, security } = options;
  const app = Fastify({ logger: false, forceCloseConnections: true, bodyLimit: 1024 * 1024 });

  // A changing route registered around `mutation` is a bug. Fail at startup, not in use.
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const changes = methods.some((m) => isMutation(m) && m !== "OPTIONS");
    if (changes && !route.config?.guardedMutation && !route.config?.login) {
      throw new Error(`${methods.join(",")} ${route.url} must be registered with mutation() (src/server/app.ts)`);
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
    const path = request.url.split("?", 1)[0] ?? "/";
    // One origin: the page asked for at `localhost` is at 127.0.0.1, where the browser's session is.
    const canonical = canonicalRedirect(security, { method: request.method, path, headers: request.headers }, request.url);
    if (canonical !== null) return reply.code(307).header("Location", canonical).header("Cache-Control", "no-store").send();
    guard(security, {
      method: request.method,
      path,
      headers: request.headers,
      isLogin: request.method === "POST" && path === API.session,
    });
  });

  app.setErrorHandler((error, _request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (error instanceof Refusal) return reply.code(error.status).send(apiError(error.kind, error.message));
    if (error instanceof HttpError) return reply.code(error.status).send(apiError(error.kind, error.message));
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return reply.code(status).send(apiError("invalid-request", "the request could not be read"));
    }
    return reply.code(500).send(apiError("failed", error instanceof Error ? error.message : String(error)));
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return reply.code(404).send(apiError("not-found", "no such route"));
  });

  const session: Session = { version: VERSION, csrfToken: security.csrfToken, capabilities: CAPABILITIES, launchProject: options.launchProject ?? null };

  // --- Session -------------------------------------------------------------

  read(app, API.session, SessionSchema, async () => session);

  // The one unguarded POST: it trades the launch secret for the session cookie.
  // Host and origin are still checked, and it changes nothing on disk.
  app.post(API.session, { config: { login: true } }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = SessionRequestSchema.safeParse(request.body);
    if (!body.success || !safeEqual(body.data.token, security.secret)) {
      throw new Refusal(401, "wrong token: run `speckeeper serve`, which opens this page signed in");
    }
    reply.header("Set-Cookie", sessionCookie(security, requestPort(security, request.headers)));
    return SessionSchema.parse(session);
  });

  // --- Projects ------------------------------------------------------------

  registerProjects(app, host, { chooseFolder: options.chooseFolder === undefined ? systemFolderDialog() : options.chooseFolder, openTerminal: options.openTerminal === undefined ? systemTerminal() : options.openTerminal, claudeCode: options.claudeCode ?? null, repositories: options.repositories ?? null });

  // --- Reader --------------------------------------------------------------

  read(app, scoped(API.project), ProjectSummarySchema, async (request) => (await (await host.of(request)).workspace.snapshot()).summary);

  read(app, scoped(API.documents), DocumentListSchema, async (request) => {
    const snapshot = await (await host.of(request)).workspace.snapshot();
    return { revision: snapshot.revision, documents: [...snapshot.documents] };
  });

  read(app, scoped(API.document), DocumentResponseSchema, async (request) => {
    const { workspace } = await host.of(request);
    const key = (request.query as { key?: unknown }).key;
    if (typeof key !== "string" || key === "") throw new HttpError(400, "invalid-request", "key is required");
    const snapshot = await workspace.snapshot();
    const document = snapshot.byKey.get(key);
    if (!document) throw new HttpError(404, "not-found", `no document ${key}`);
    return { revision: snapshot.revision, document };
  });

  read(app, scoped(API.domain), DomainResponseSchema, async (request) => {
    const snapshot = await (await host.of(request)).workspace.snapshot();
    return { revision: snapshot.revision, domain: snapshot.domain };
  });

  read(app, scoped(API.search), SearchResponseSchema, async (request) => {
    const { workspace } = await host.of(request);
    const query = request.query as { q?: unknown; labels?: unknown; doc?: unknown; limit?: unknown };
    const limit = typeof query.limit === "string" && /^\d{1,4}$/.test(query.limit) ? Number(query.limit) : DEFAULT_SEARCH_LIMIT;
    return search(await workspace.snapshot(), {
      q: typeof query.q === "string" ? query.q.slice(0, 500) : "",
      labels: parseLabels(query.labels),
      docKey: typeof query.doc === "string" && query.doc !== "" ? query.doc : null,
      limit,
    });
  });

  // --- Events --------------------------------------------------------------

  // One stream per page and project: what changes in a project is told to the
  // pages that have that project open, and to no other.
  app.get(scoped(API.events), async (request: FastifyRequest, reply: FastifyReply) => {
    const opened = await host.of(request);
    const { workspace, streams } = opened;
    const { revision } = await workspace.snapshot();
    // Changes are being noticed before the page is told to read: what it lists after `hello` misses nothing.
    await opened.watchRuns().ready.catch(() => {});
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    res.write("retry: 1000\n\n");
    writeEvent(res, { type: "hello", revision });
    streams.add(res);
    const unsubscribe = workspace.subscribe((next) => writeEvent(res, { type: "specs-changed", revision: next }));
    const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 25_000);
    heartbeat.unref();
    request.raw.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(res);
      opened.unwatchRuns();
    });
    try {
      host.registry.opened(opened.entry.id);
    } catch {
      // When it was last opened is a convenience; the page is open all the same.
    }
  });

  // --- Runs ----------------------------------------------------------------

  const starter = registerStart(app, host, { env: options.env });
  const automatic = createAutomaticSync(host, starter, { intervalMs: options.automatic?.intervalMs ?? null, now: options.automatic?.now, env: options.env });
  app.decorate("automaticSync", automatic);
  registerRuns(app, host, starter, automatic);
  registerSync(app, host, automatic, { env: options.env });
  const upkeep = createUpkeep(host, { intervalMs: options.automatic?.intervalMs == null ? null : DEFAULT_UPKEEP_INTERVAL_MS, now: options.automatic?.now, env: options.env });
  app.decorate("upkeep", upkeep);
  registerUpkeep(app, host, upkeep);

  // Automatic sync and upkeep stop looking, runs started here end with the server, and every stream with them.
  app.addHook("preClose", async () => {
    automatic.close();
    upkeep.close();
    await starter.close();
    await automatic.idle();
    await upkeep.idle();
    host.close();
  });

  // --- Inbox ---------------------------------------------------------------

  registerInbox(app, host);

  // --- Requirements ----------------------------------------------------------

  registerRequirements(app, host, { chooseFile: options.chooseFile === undefined ? systemFileDialog() : options.chooseFile });

  // --- Plans ---------------------------------------------------------------

  registerPlans(app, host);

  // --- Mutations -----------------------------------------------------------

  // Changes nothing. It exists so the mutation guard can be exercised end to
  // end without touching a project.
  mutation(app, API.noop, { body: z.object({}), response: NoopResponseSchema }, async () => ({ ok: true as const }));

  // --- The web app ---------------------------------------------------------

  serveStatic(app, options.webRoot);

  return app;
}
