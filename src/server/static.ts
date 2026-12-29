/**
 * Serves the built web app (`dist/web`, made by `npm run build:web`). Only
 * files found in that directory when it is listed are ever served: a request
 * path is looked up in the listing, never joined to a directory, so nothing
 * else on disk can be reached.
 */
import type { FastifyInstance } from "fastify";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where `npm run build:web` puts the web app. */
export const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "web");
export const BUILD_COMMAND = "npm run build:web";

export function webIsBuilt(webRoot: string = WEB_ROOT): boolean {
  return existsSync(join(webRoot, "index.html"));
}

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** URL path to file, for every file under the web root. */
function listFiles(webRoot: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string, prefix: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      else if (entry.isFile() && TYPES[extname(entry.name).toLowerCase()]) files.set(`/${prefix}${entry.name}`, join(dir, entry.name));
    }
  };
  walk(webRoot, "");
  return files;
}

/** This installation's launcher: `node <this> serve` works whether or not `speckeeper` is on the PATH. */
export const LAUNCHER = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "speckeeper.js");

/** One word of a shell command, quoted when it needs to be. */
export const shellWord = (s: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The command that starts the workspace and lets this computer's browser in, as it can be pasted into a terminal. */
export const SERVE_COMMAND = `node ${shellWord(LAUNCHER)} serve`;

/** The name of the page's `<meta>` that carries `SERVE_COMMAND`: the lock screen is drawn before any API answers it. */
export const SERVE_META = "speckeeper-serve";

const attribute = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The page with the serve command in its head. No script: the Content-Security-Policy allows none inline. */
export function withServeCommand(html: string, command: string = SERVE_COMMAND): string {
  const meta = `<meta name="${SERVE_META}" content="${attribute(command)}">`;
  return html.includes("</head>") ? html.replace("</head>", `${meta}</head>`) : `${meta}${html}`;
}

const NOT_BUILT = `The workspace's web app is not built.\nBuild it with: ${BUILD_COMMAND}\n`;

export function serveStatic(app: FastifyInstance, webRoot: string | null): void {
  let files = webRoot ? listFiles(webRoot) : new Map<string, string>();

  app.get("/*", async (request, reply) => {
    const path = request.url.split("?", 1)[0] ?? "/";
    if (path.startsWith("/api/")) return reply.callNotFound();
    const wanted = path === "/" ? "/index.html" : path;
    // A rebuild changes the hashed file names. List again for the page itself and on a miss.
    if (webRoot && (wanted === "/index.html" || !files.has(wanted))) files = listFiles(webRoot);
    const file = files.get(wanted);
    if (!file) {
      if (wanted === "/index.html") {
        return reply.code(503).header("Cache-Control", "no-store").type("text/plain; charset=utf-8").send(NOT_BUILT);
      }
      return reply.callNotFound();
    }
    let body: Buffer;
    try {
      body = await readFile(file);
    } catch {
      return reply.callNotFound();
    }
    if (wanted === "/index.html") body = Buffer.from(withServeCommand(body.toString("utf8")));
    // Vite names files under assets/ by their content, so they never change.
    const immutable = wanted.startsWith("/assets/");
    return reply
      .header("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "no-store")
      .type(TYPES[extname(file).toLowerCase()] ?? "application/octet-stream")
      .send(body);
  });
}
