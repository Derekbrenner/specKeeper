/**
 * The viewer's HTTP server. Loopback only, GET only, read-only: it reads spec
 * files on every request, serves the page from this package and never writes,
 * calls a model or reaches the network.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSpecSet } from "../documents/index.ts";
import type { SpecLocation } from "../documents/index.ts";
import { buildViewModel } from "./model.ts";
import type { ViewModel } from "./model.ts";

export const LOOPBACK = "127.0.0.1";
export const DEFAULT_PORT = 4517;

const PAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "page");

/** The page's own files. Nothing else on disk is ever served. */
const ASSETS: Readonly<Record<string, { file: string; type: string }>> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.css": { file: "app.css", type: "text/css; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};

/** No inline script or style, and nothing from another host. */
const CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * A fingerprint of the spec files' names, sizes and modification times. Cheap
 * enough to poll; it changes when a file is edited, added, removed or renamed.
 */
export async function specRevision(location: SpecLocation): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (relative: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(join(location.projectRoot, relative), { withFileTypes: true });
    } catch (e) {
      hash.update(`${relative}\0!${(e as NodeJS.ErrnoException).code ?? "error"}\0`);
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".")) await walk(path);
      } else if (entry.name.toLowerCase().endsWith(".md")) {
        try {
          const s = await stat(join(location.projectRoot, path));
          hash.update(`${path}\0${s.size}\0${s.mtimeMs}\0${s.ino}\0`);
        } catch {
          hash.update(`${path}\0gone\0`);
        }
      }
    }
  };
  await walk(location.specRoot.replace(/\/+$/, ""));
  return hash.digest("hex").slice(0, 16);
}

/** Reads the spec set fresh and builds the model the page renders. */
export async function loadViewModel(location: SpecLocation): Promise<ViewModel> {
  // The revision is taken first: a file edited during the read gives a newer
  // revision on the next poll, and the page fetches again.
  const revision = await specRevision(location);
  return buildViewModel(await loadSpecSet(location), location, { revision });
}

export interface ViewerOptions {
  readonly location: SpecLocation;
  /** 0 picks a free port. Default `DEFAULT_PORT`, falling back to a free port when it is taken. */
  readonly port?: number;
  /** How often to look for changed spec files while a page is open, in milliseconds. */
  readonly pollMs?: number;
}

export interface Viewer {
  readonly url: string;
  readonly port: number;
  readonly close: () => Promise<void>;
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (e: Error): void => reject(e);
    server.once("error", onError);
    server.listen(port, LOOPBACK, () => {
      server.off("error", onError);
      resolve();
    });
  });
}

export async function startViewer(options: ViewerOptions): Promise<Viewer> {
  const { location } = options;
  const streams = new Set<ServerResponse>();
  let lastRevision: string | null = null;
  let polling = false;

  const send = (res: ServerResponse, status: number, type: string, body: string | Uint8Array): void => {
    res.writeHead(status, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    });
    res.end(body);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // A page on another site must not reach this server through a DNS name it controls.
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (host !== LOOPBACK && host !== "localhost" && host !== "[::1]") {
      return send(res, 403, "text/plain; charset=utf-8", "speckeeper view answers on 127.0.0.1 only\n");
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      return send(res, 405, "text/plain; charset=utf-8", "the viewer is read-only\n");
    }
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;

    if (path === "/api/model") {
      const model = await loadViewModel(location);
      return send(res, 200, "application/json; charset=utf-8", JSON.stringify(model));
    }
    if (path === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        Connection: "keep-alive",
      });
      res.write(`retry: 1000\nevent: revision\ndata: ${await specRevision(location)}\n\n`);
      streams.add(res);
      req.on("close", () => streams.delete(res));
      return;
    }
    const asset = ASSETS[path];
    if (asset) return send(res, 200, asset.type, await readFile(join(PAGE_DIR, asset.file)));
    return send(res, 404, "text/plain; charset=utf-8", "not found\n");
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) res.end();
      else send(res, 500, "text/plain; charset=utf-8", `${e instanceof Error ? e.message : String(e)}\n`);
    });
  });

  // Tell open pages when the spec files change. Idle when no page is open.
  const timer = setInterval(() => {
    if (streams.size === 0 || polling) return;
    polling = true;
    specRevision(location)
      .then((revision) => {
        if (revision === lastRevision) return;
        lastRevision = revision;
        for (const res of streams) res.write(`event: revision\ndata: ${revision}\n\n`);
      })
      .catch(() => {})
      .finally(() => {
        polling = false;
      });
  }, options.pollMs ?? 500);
  timer.unref();

  try {
    await listen(server, options.port ?? DEFAULT_PORT);
  } catch (e) {
    if (options.port !== undefined || (e as NodeJS.ErrnoException).code !== "EADDRINUSE") {
      clearInterval(timer);
      throw e;
    }
    await listen(server, 0);
  }
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://${LOOPBACK}:${port}/`,
    port,
    close: () =>
      new Promise((resolve) => {
        clearInterval(timer);
        for (const res of streams) res.end();
        streams.clear();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
