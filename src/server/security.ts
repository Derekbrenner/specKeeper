/**
 * The workspace server's protection (PRV-05). The server answers on loopback
 * only, but a loopback port is reachable by every page the browser has open
 * and every local process, so each request is checked:
 *
 * 1. Host. The Host header must name this server (`127.0.0.1` or `localhost`
 *    and its port). A page that reaches the port through a DNS name it
 *    controls is refused. A request for the page itself at `localhost` is
 *    sent on to `127.0.0.1`, the one origin the session cookie belongs to.
 * 2. Origin, on `/api/`. A request that carries an Origin must carry this
 *    server's own. A mutation must carry one. `Sec-Fetch-Site`, when the
 *    browser sends it, must not be cross-site. No CORS header is ever sent,
 *    so no preflight succeeds.
 * 3. Session, on `/api/`. The secret travels in the fragment of the link
 *    `speckeeper serve` opens. The page exchanges it once
 *    (`POST /api/session`) for an HttpOnly, SameSite=Strict cookie; every
 *    other API request needs the cookie. The secret is made once per
 *    installation and kept beside the registry of projects, in a file only
 *    its owner can read, so a browser that was let in once stays let in when
 *    the server restarts. `speckeeper serve --rotate-secret` makes a new one,
 *    which locks every browser out until `serve` opens it again. (This is
 *    wider than PRV-05's "per-launch secret", by the project owner's choice.)
 * 4. CSRF, on every mutation (any method but GET and HEAD). The request must
 *    also carry the session's CSRF token in `X-SpecKeeper-CSRF` and a JSON
 *    body type. A form on another site can send neither.
 *
 * `guard` applies all four from one `onRequest` hook, before any handler runs.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { CSRF_HEADER } from "./shared/api.ts";

export const LOOPBACK = "127.0.0.1";

const LOOPBACK_NAMES: ReadonlySet<string> = new Set([LOOPBACK, "localhost"]);

export interface Security {
  /** The secret a browser is let in with. Per installation when kept in a file, and then read again whenever the file changes; else per launch. */
  readonly secret: string;
  /** Handed to a signed-in page, sent back on every mutation. New with every launch. */
  readonly csrfToken: string;
  /**
   * Origins besides the server's own that may call the API: the Vite
   * development server, which proxies to this one. Empty in normal use.
   */
  readonly extraOrigins: readonly string[];
  /** The port the server listens on; null before it listens (and under inject in tests). */
  port: number | null;
}

/** The file the installation's secret is kept in, beside the registry of projects. */
export const SECRET_FILE = "secret";
const SECRET_PATTERN = /^[A-Za-z0-9_-]{40,200}$/;
const newSecret = (): string => randomBytes(32).toString("base64url");

function writeSecret(dir: string, secret: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, `.${SECRET_FILE}.${process.pid}.${randomBytes(4).toString("hex")}`);
  // Owner only, from the moment it exists.
  writeFileSync(temporary, `${secret}\n`, { mode: 0o600, flag: "wx" });
  renameSync(temporary, join(dir, SECRET_FILE));
}

/** The installation's secret: read from `dir`, made there when there is none or it is not one. The file is the owner's alone. */
export function loadSecret(dir: string): string {
  if (!isAbsolute(dir)) throw new Error("the secret is kept in a directory given by its absolute path");
  const file = join(dir, SECRET_FILE);
  try {
    const secret = readFileSync(file, "utf8").trim();
    if (SECRET_PATTERN.test(secret)) {
      // Readable by others, it is not a secret: close it.
      if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
      return secret;
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`the workspace's secret at ${file} cannot be read: ${(e as Error).message}`);
  }
  const secret = newSecret();
  writeSecret(dir, secret);
  return secret;
}

/** Replaces the installation's secret. Every browser let in before is locked out, also of a server that is running. */
export function rotateSecret(dir: string): string {
  if (!isAbsolute(dir)) throw new Error("the secret is kept in a directory given by its absolute path");
  const secret = newSecret();
  writeSecret(dir, secret);
  return secret;
}

/**
 * `secretDir`: keep the secret there, per installation, and follow the file
 * when it is rotated. Without it the secret lasts as long as this object.
 */
export function createSecurity(options: { extraOrigins?: readonly string[]; secretDir?: string | undefined } = {}): Security {
  const dir = options.secretDir;
  let secret = dir === undefined ? newSecret() : loadSecret(dir);
  let stamp: string | null = null;
  const current = (): string => {
    if (dir === undefined) return secret;
    let now: string | null = null;
    try {
      const s = statSync(join(dir, SECRET_FILE));
      now = `${s.size}:${s.mtimeMs}:${s.ino}`;
    } catch {
      // Deleted: a new one is made, and what was let in before is not any more.
    }
    if (now === null || now !== stamp) {
      secret = loadSecret(dir);
      const s = statSync(join(dir, SECRET_FILE));
      stamp = `${s.size}:${s.mtimeMs}:${s.ino}`;
    }
    return secret;
  };
  return {
    get secret() {
      return current();
    },
    csrfToken: randomBytes(32).toString("base64url"),
    extraOrigins: options.extraOrigins ?? [],
    port: null,
  };
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A refusal, with the status and the `ApiError` kind to answer with. */
export class Refusal extends Error {
  readonly status: 401 | 403;
  readonly kind: "unauthorized" | "forbidden";
  constructor(status: 401 | 403, message: string) {
    super(message);
    this.status = status;
    this.kind = status === 401 ? "unauthorized" : "forbidden";
  }
}

/** What the guard needs of a request. Header names are lower case. */
export interface GuardedRequest {
  readonly method: string;
  /** Path without the query string. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** True for the one route that takes the launch secret instead of a session. */
  readonly isLogin: boolean;
}

function header(request: GuardedRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

interface HostPort {
  readonly host: string;
  readonly port: number | null;
}

function parseHost(value: string | undefined): HostPort | null {
  if (!value) return null;
  const m = /^([^:\s]+)(?::(\d{1,5}))?$/.exec(value.trim().toLowerCase());
  if (!m) return null;
  return { host: m[1]!, port: m[2] !== undefined ? Number(m[2]) : null };
}

export function sessionCookieName(port: number | null): string {
  // Cookies are shared by every port of a host. The port in the name keeps two
  // workspaces from overwriting each other's session.
  return `speckeeper_session_${port ?? 0}`;
}

export const SESSION_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

export function sessionCookie(security: Security, port: number | null): string {
  // Kept for a year, so that a browser let in once is still let in after a restart.
  return `${sessionCookieName(port)}=${security.secret}; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; HttpOnly; SameSite=Strict`;
}

function cookieValue(request: GuardedRequest, name: string): string | null {
  const raw = header(request, "cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function isMutation(method: string): boolean {
  return method !== "GET" && method !== "HEAD";
}

/** The port a request was addressed to, for naming its session cookie. */
export function requestPort(security: Security, headers: GuardedRequest["headers"]): number | null {
  if (security.port !== null) return security.port;
  const value = headers["host"];
  return parseHost(Array.isArray(value) ? value[0] : value)?.port ?? null;
}

/**
 * Where a page request made under another name of this server belongs: the
 * same path on `127.0.0.1`. A browser keeps cookies per host name, so one let
 * in at `127.0.0.1` holds nothing for `localhost`; with one canonical origin
 * its session applies. Only for the page and its files (GET or HEAD outside
 * `/api/`): API requests keep their Host and Origin checks and are never
 * redirected. Null when the request is already there, or is not one of ours.
 */
export function canonicalRedirect(security: Security, request: Pick<GuardedRequest, "method" | "path" | "headers">, url: string): string | null {
  if (isMutation(request.method) || request.path.startsWith("/api/") || !url.startsWith("/") || url.startsWith("//")) return null;
  const value = request.headers["host"];
  const host = parseHost(Array.isArray(value) ? value[0] : value);
  if (!host || host.host === LOOPBACK || !LOOPBACK_NAMES.has(host.host)) return null;
  if (security.port !== null && host.port !== security.port) return null;
  const port = security.port ?? host.port;
  return `http://${LOOPBACK}${port !== null ? `:${port}` : ""}${url}`;
}

/** Throws a `Refusal` unless the request may proceed. */
export function guard(security: Security, request: GuardedRequest): void {
  // 1. Host.
  const host = parseHost(header(request, "host"));
  if (!host || !LOOPBACK_NAMES.has(host.host) || (security.port !== null && host.port !== security.port)) {
    throw new Refusal(403, "this server answers on 127.0.0.1 only");
  }
  if (!request.path.startsWith("/api/")) return;

  // 2. Origin.
  const mutation = isMutation(request.method);
  const site = header(request, "sec-fetch-site");
  if (site !== undefined && site !== "same-origin" && !(site === "none" && !mutation)) {
    throw new Refusal(403, "cross-site requests are refused");
  }
  const origin = header(request, "origin");
  if (origin !== undefined) {
    const own = `http://${host.host}${host.port !== null ? `:${host.port}` : ""}`;
    if (origin !== own && !security.extraOrigins.includes(origin)) {
      throw new Refusal(403, "requests from another origin are refused");
    }
  } else if (mutation) {
    throw new Refusal(403, "a change must come from the workspace page (no Origin header)");
  }
  if (mutation && !/^application\/json\b/i.test(header(request, "content-type") ?? "")) {
    throw new Refusal(403, "a change must be sent as application/json");
  }

  // 3. Session. The login route is the one way to get one.
  if (request.isLogin) return;
  const cookie = cookieValue(request, sessionCookieName(security.port ?? host.port));
  if (cookie === null || !safeEqual(cookie, security.secret)) {
    throw new Refusal(401, "no session: run `speckeeper serve`, which opens this page signed in");
  }

  // 4. CSRF.
  if (mutation) {
    const token = header(request, CSRF_HEADER);
    if (token === undefined || !safeEqual(token, security.csrfToken)) {
      throw new Refusal(403, "missing or wrong CSRF token");
    }
  }
}

/** No inline script or style, nothing from another host, no framing. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
};
