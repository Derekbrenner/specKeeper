import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { EXIT_FAILED, EXIT_OK, UsageError } from "../cli/io.ts";
import type { CliIo, Command } from "../cli/io.ts";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_SPEC_ROOT, findConfiguredRoot } from "../project/index.ts";
import { DEFAULT_PORT, findRunning, launchFragment, loadSecret, openRegistry, registryDir, rotateSecret, startServer } from "./index.ts";
import { LOOPBACK } from "./security.ts";
import { realpathSync } from "node:fs";
import { BUILD_COMMAND, webIsBuilt } from "./static.ts";

/** Opens the URL in the default browser. Failing to is not an error: the URL is printed. */
function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args as string[], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The URL is on the terminal.
  }
}

/**
 * Set to the Vite development server's origin (`npm run dev:web`) to let its
 * pages call this server. Development only; see package.json `dev:server`.
 */
const DEV_ORIGIN_ENV = "SPECKEEPER_DEV_ORIGIN";

/**
 * The project `serve` was started in, if it was started in one: the nearest
 * folder at or above `cwd` with a project.toml, or `cwd` itself when it holds
 * a `specs/` folder (a project not set up yet, which the reader can show all
 * the same). Any other folder is no project: the page then opens the list.
 */
export function projectAt(cwd: string): string | null {
  const configured = findConfiguredRoot(cwd);
  if (configured !== null) return configured;
  try {
    return statSync(join(cwd, DEFAULT_SPEC_ROOT)).isDirectory() ? resolve(cwd) : null;
  } catch {
    return null;
  }
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        port: { type: "string" },
        "no-open": { type: "boolean", default: false },
        "rotate-secret": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
      allowPositionals: false,
      strict: true,
    }));
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  let port: number | undefined;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!/^\d+$/.test(values.port) || port > 65535) {
      throw new UsageError(`--port must be a number from 0 to 65535, not "${values.port}"`);
    }
  }

  const devOrigin = process.env[DEV_ORIGIN_ENV]?.replace(/\/+$/, "") || null;
  if (devOrigin !== null && !/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(devOrigin)) {
    throw new UsageError(`${DEV_ORIGIN_ENV} must be a loopback origin such as http://localhost:5173`);
  }
  if (!webIsBuilt() && devOrigin === null) {
    const message = `the workspace's web app is not built. Build it with: ${BUILD_COMMAND}`;
    if (values.json) io.stdout(JSON.stringify({ command: "serve", ok: false, error: { kind: "failed", message } }) + "\n");
    else io.stderr(`speckeeper: ${message}\n`);
    return EXIT_FAILED;
  }

  const projectRoot = projectAt(io.cwd);
  if (projectRoot !== null && !existsSync(projectRoot)) throw new UsageError(`there is no folder ${projectRoot}`);

  const home = registryDir();
  if (values["rotate-secret"]) {
    rotateSecret(home);
    if (!values.json) io.stderr("speckeeper: the workspace's secret was replaced. Browsers let in before are locked out until `speckeeper serve` opens them again.\n");
  }

  // One workspace per installation: when it is running already, this opens it instead of starting a second.
  const wanted = port ?? DEFAULT_PORT;
  const secret = loadSecret(home);
  if (wanted !== 0 && devOrigin === null && (await findRunning(wanted, secret))) {
    const projectId = projectRoot === null ? null : openRegistry(home).add(realpathSync(projectRoot)).id;
    const url = `http://${LOOPBACK}:${wanted}/${launchFragment(secret, projectId)}`;
    if (values.json) {
      io.stdout(JSON.stringify({ command: "serve", ok: true, url, port: wanted, running: true, project: projectRoot === null ? null : { id: projectId, path: projectRoot }, registry: openRegistry(home).file }) + "\n");
    } else {
      io.stdout(`SpecKeeper is already running at http://${LOOPBACK}:${wanted}/${projectRoot === null ? "" : `; opening ${projectRoot} there`}.\n${values["no-open"] ? `\n  ${url}\n` : ""}`);
    }
    if (!values["no-open"]) openBrowser(url);
    return EXIT_OK;
  }

  const server = await startServer({ projectRoot, registryDir: home, ...(port === undefined ? {} : { port }), devOrigin, claudeCode: io.claudeCode ?? null, repositories: io.repositories ?? null });
  const open = server.devLaunchUrl ?? server.launchUrl;
  if (values.json) {
    io.stdout(JSON.stringify({ command: "serve", ok: true, url: open, port: server.port, running: false, project: projectRoot === null ? null : { id: server.projectId, path: projectRoot }, registry: server.registry }) + "\n");
  } else {
    io.stdout(
      `SpecKeeper workspace${projectRoot === null ? ": no project here, so it opens the list of your projects" : ` for ${projectRoot}`}\n\n  ${open}\n\n` +
        `Projects are listed in ${server.registry}.\n` +
        (server.devLaunchUrl ? `Development: API on ${server.url}, pages from ${devOrigin}.\n` : "") +
        `This browser stays signed in after it has opened the link once: from then on http://${LOOPBACK}:${server.port}/ just works, also after a restart.\n` +
        "The link holds this installation's secret and works on this machine only; `speckeeper serve --rotate-secret` replaces it. Press Ctrl+C to stop.\n",
    );
  }
  if (!values["no-open"]) openBrowser(open);

  await new Promise<void>((resolve) => {
    const stop = (): void => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
  await server.close();
  return EXIT_OK;
}

export const serveCommand: Command = {
  name: "serve",
  usage: "speckeeper serve [--port N] [--no-open] [--rotate-secret]",
  summary: "open the browser workspace, on this machine only: this folder's project, or the list of your projects",
  run,
};
