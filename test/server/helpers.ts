import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import type { FastifyInstance } from "fastify";
import type { RepositoryCreator } from "../../src/repository/index.ts";
import type { ClaudeConnector } from "../../src/connect/index.ts";
import { buildApp } from "../../src/server/app.ts";
import { createSecurity, sessionCookieName } from "../../src/server/security.ts";
import type { Security } from "../../src/server/security.ts";
import { ProjectHost } from "../../src/server/projects.ts";
import type { ChooseFolder, OpenTerminal } from "../../src/server/projects.ts";
import { openRegistry } from "../../src/server/registry.ts";
import type { Registry } from "../../src/server/registry.ts";
import { CSRF_HEADER, GLOBAL_ROUTES, projectApi } from "../../src/server/shared/api.ts";
import { PROJECT_ROOT } from "../helpers.ts";

const temps: string[] = [];
const closers: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closers) await close();
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

export function onCleanup(close: () => Promise<void> | void): void {
  closers.push(close);
}

/** A temporary project holding the given files. */
export function project(files: Record<string, string | Uint8Array>): string {
  const dir = mkdtempSync(join(tmpdir(), "speckeeper-serve-"));
  temps.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

export function fixture(path: string): Uint8Array {
  return readFileSync(join(PROJECT_ROOT, "fixtures", path));
}

export const HOST = "127.0.0.1:4747";
export const ORIGIN = `http://${HOST}`;

/** A temporary directory for a registry of tracked projects. No test uses the real one. */
export function registryDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "speckeeper-registry-"));
  temps.push(dir);
  return dir;
}

export interface TestHost {
  readonly app: FastifyInstance;
  readonly security: Security;
  readonly host: ProjectHost;
  readonly registry: Registry;
  /** Headers of a signed-in page reading. */
  readonly page: Record<string, string>;
  /** Headers of a signed-in page changing something. */
  readonly change: Record<string, string>;
  /** POST as a signed-in page; a header given as undefined is left out. */
  readonly post: (url: string, body: unknown, headers?: Record<string, string | undefined>) => Promise<{ status: number; body: unknown }>;
}

export interface TestApp extends TestHost {
  /** The ID the project is tracked under. */
  readonly id: string;
  /** A route as this project serves it: `/api/inbox` is `/api/p/<id>/inbox`. A route of the server itself is left as it is. */
  readonly url: (route: string) => string;
  /** GET a route of this project, or of the server, as a signed-in page. */
  readonly get: (route: string) => Promise<{ status: number; body: unknown }>;
}

export interface TestOptions {
  readonly extraOrigins?: string[];
  readonly webRoot?: string | null;
  /** The registry's directory. Default: a new temporary one. */
  readonly registryDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly chooseFolder?: ChooseFolder | null;
  readonly chooseFile?: ChooseFolder | null;
  readonly openTerminal?: OpenTerminal | null;
  readonly claudeCode?: ClaudeConnector | null;
  readonly repositories?: RepositoryCreator | null;
  readonly launchProject?: string | null;
  /** How often the projects' files are looked at for changes, in milliseconds. Default 50. */
  readonly pollMs?: number;
  /** Automatic sync's clock. Default: no timer, the real time; a test looks with `app.automaticSync.tick()`. */
  readonly automatic?: { readonly intervalMs?: number | null; readonly now?: () => Date };
}

/** The app over a registry in a temporary directory, driven with Fastify's inject: no socket is opened. */
export function testHost(options: TestOptions = {}): TestHost {
  const security = createSecurity({ extraOrigins: options.extraOrigins ?? [] });
  const registry = openRegistry(options.registryDir ?? registryDir());
  const host = new ProjectHost({ registry, pollMs: options.pollMs ?? 50 });
  const app = buildApp({ host, security, webRoot: options.webRoot ?? null, env: options.env, chooseFolder: options.chooseFolder ?? null, chooseFile: options.chooseFile ?? null, openTerminal: options.openTerminal ?? null, claudeCode: options.claudeCode ?? null, repositories: options.repositories ?? null, launchProject: options.launchProject ?? null, automatic: options.automatic });
  onCleanup(() => app.close());
  const page = { host: HOST, cookie: `${sessionCookieName(4747)}=${security.secret}` };
  const change = { ...page, origin: ORIGIN, "content-type": "application/json", [CSRF_HEADER]: security.csrfToken };
  return {
    app,
    security,
    host,
    registry,
    page,
    change,
    post: async (url, body, headers = {}) => {
      const merged = Object.fromEntries(Object.entries({ ...change, ...headers }).filter(([, v]) => v !== undefined)) as Record<string, string>;
      const res = await app.inject({ method: "POST", url, headers: merged, payload: JSON.stringify(body) });
      return { status: res.statusCode, body: res.json() };
    },
  };
}

/** The app with one tracked project. Its routes are reached through `url`, `get` and `post`. */
export function testApp(projectRoot: string, options: TestOptions = {}): TestApp {
  const t = testHost(options);
  const { id } = t.registry.add(projectRoot);
  const url = (route: string): string => (GLOBAL_ROUTES.has(route.split("?", 1)[0]!) || route.startsWith("/api/p/") || !route.startsWith("/api/") ? route : projectApi(id, route));
  return {
    ...t,
    id,
    url,
    post: (route, body, headers) => t.post(url(route), body, headers),
    get: async (route) => {
      const res = await t.app.inject({ method: "GET", url: url(route), headers: t.page });
      return { status: res.statusCode, body: res.json() };
    },
  };
}

/** The secret in the link a server opens. */
export function secretOf(server: { readonly launchUrl: string }): string {
  return /#token=([\w-]+)/.exec(server.launchUrl)![1]!;
}
