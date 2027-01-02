/**
 * The workspace server (`speckeeper serve`): Fastify on loopback over the
 * files of the projects in the registry. See app.ts for the routes,
 * projects.ts and registry.ts for which folders it serves, security.ts for
 * the protection and shared/model.ts for what travels to the browser.
 */
import { createServer } from "node:net";
import { realpathSync } from "node:fs";
import type { ClaudeConnector } from "../connect/index.ts";
import type { RepositoryCreator } from "../repository/index.ts";
import { buildApp } from "./app.ts";
import { DEFAULT_AUTOMATIC_INTERVAL_MS } from "./automatic.ts";
import { ProjectHost } from "./projects.ts";
import type { ChooseFolder } from "./projects.ts";
import { openRegistry, registryDir } from "./registry.ts";
import { LOOPBACK, createSecurity, sessionCookieName } from "./security.ts";
import { API, PROJECT_FRAGMENT, TOKEN_FRAGMENT } from "./shared/api.ts";
import { SessionSchema } from "./shared/model.ts";
import { WEB_ROOT } from "./static.ts";

export { buildApp, mutation, read, scoped, CAPABILITIES, HttpError } from "./app.ts";
export { LOOPBACK, createSecurity, loadSecret, rotateSecret } from "./security.ts";
export { openWorkspace } from "./workspace.ts";
export { ProjectHost } from "./projects.ts";
export { REGISTRY_ENV, openRegistry, registryDir } from "./registry.ts";
export { BUILD_COMMAND, WEB_ROOT, webIsBuilt } from "./static.ts";

export const DEFAULT_PORT = 4747;

export interface ServeOptions {
  /**
   * The project folder `serve` was started in: tracked from now on if it was
   * not, and the first thing the page opens. Null or left out: the server was
   * started outside any project, and the page opens the project list.
   */
  readonly projectRoot?: string | null;
  /** Where the registry of tracked projects is kept. Default `registryDir()`: the user's own, or `SPECKEEPER_HOME`. */
  readonly registryDir?: string;
  /** 0 picks a free port. Default `DEFAULT_PORT`, falling back to a free port when it is taken. */
  readonly port?: number;
  /** Directory of the built web app. Default `dist/web` of this package. */
  readonly webRoot?: string | null;
  /** Another origin allowed to call the API: the Vite development server. */
  readonly devOrigin?: string | null;
  readonly pollMs?: number;
  /** The environment of runs started from the page. Default `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Opens the folder dialog. Default: the system's. Null: none. */
  readonly chooseFolder?: ChooseFolder | null;
  /** Connects Claude Code when a project is added. Default null: the user's setup is neither looked at nor changed. */
  readonly claudeCode?: ClaudeConnector | null;
  /** Makes a folder without Git a repository when its project is added. Default null. */
  readonly repositories?: RepositoryCreator | null;
  /** How often automatic sync looks at HEAD, in milliseconds. Default `DEFAULT_AUTOMATIC_INTERVAL_MS`. Null: never by itself. */
  readonly automaticIntervalMs?: number | null;
}

export interface RunningServer {
  /** `http://127.0.0.1:<port>/`, without the secret. */
  readonly url: string;
  /** The URL to open: `url` with the per-launch secret in its fragment. */
  readonly launchUrl: string;
  /** The same for the development server, when `devOrigin` is set. */
  readonly devLaunchUrl: string | null;
  readonly port: number;
  /** The registry file this server reads its projects from. */
  readonly registry: string;
  /** The ID `projectRoot` is tracked under; null when the server was started outside a project. */
  readonly projectId: string | null;
  readonly close: () => Promise<void>;
}

/** The fragment of the link that lets a browser in, and opens a project when one is named. */
export function launchFragment(secret: string, projectId: string | null): string {
  return `#${TOKEN_FRAGMENT}=${secret}${projectId === null ? "" : `&${PROJECT_FRAGMENT}=${projectId}`}`;
}

/**
 * Whether a SpecKeeper server of this installation already listens on `port`:
 * one that takes this installation's secret. Anything else there, another
 * program or a server with another secret, is not it.
 */
export async function findRunning(port: number, secret: string): Promise<boolean> {
  try {
    const res = await fetch(`http://${LOOPBACK}:${port}${API.session}`, { headers: { cookie: `${sessionCookieName(port)}=${secret}` }, signal: AbortSignal.timeout(1500), redirect: "error" });
    return res.ok && SessionSchema.safeParse(await res.json()).success;
  } catch {
    return false;
  }
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, LOOPBACK, () => probe.close(() => resolve(true)));
  });
}

export async function startServer(options: ServeOptions = {}): Promise<RunningServer> {
  const dir = options.registryDir ?? registryDir(options.env ?? process.env);
  // The secret is the installation's, kept beside the registry: a browser let in once stays let in across restarts.
  const security = createSecurity({ extraOrigins: options.devOrigin ? [options.devOrigin] : [], secretDir: dir });
  const registry = openRegistry(dir);
  // Tracking the folder `serve` was started in writes the registry only: nothing in the folder is created.
  const projectId = options.projectRoot ? registry.add(realpathSync(options.projectRoot)).id : null;
  const host = new ProjectHost({ registry, pollMs: options.pollMs });
  const app = buildApp({
    host,
    security,
    webRoot: options.webRoot === undefined ? WEB_ROOT : options.webRoot,
    launchProject: projectId,
    env: options.env,
    claudeCode: options.claudeCode ?? null,
    repositories: options.repositories ?? null,
    automatic: { intervalMs: options.automaticIntervalMs === undefined ? DEFAULT_AUTOMATIC_INTERVAL_MS : options.automaticIntervalMs },
    ...(options.chooseFolder === undefined ? {} : { chooseFolder: options.chooseFolder }),
  });

  let port = options.port ?? DEFAULT_PORT;
  if (options.port === undefined && !(await portIsFree(port))) port = 0;
  try {
    // Loopback only (PRV-05): never 0.0.0.0, never a name that could resolve elsewhere.
    await app.listen({ port, host: LOOPBACK });
  } catch (e) {
    await app.close().catch(() => {});
    throw e;
  }
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("the server has no port");
  security.port = address.port;

  const url = `http://${LOOPBACK}:${address.port}/`;
  const fragment = launchFragment(security.secret, projectId);
  return {
    url,
    launchUrl: url + fragment,
    devLaunchUrl: options.devOrigin ? `${options.devOrigin}/${fragment}` : null,
    port: address.port,
    registry: registry.file,
    projectId,
    close: () => app.close(),
  };
}
