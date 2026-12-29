/**
 * The browser's side of the API. Every response is validated against the
 * shared wire model, so a server that drifts fails loudly here and not
 * somewhere in a component.
 */
import type { z } from "zod";
import { API, CSRF_HEADER, projectApi } from "../../server/shared/api.ts";
import { ApiErrorSchema, SessionSchema } from "../../server/shared/model.ts";
import type { Session } from "../../server/shared/model.ts";

export class ApiFailure extends Error {
  readonly status: number;
  readonly kind: string;
  constructor(status: number, kind: string, message: string) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

let csrfToken: string | null = null;
let project: string | null = null;

/** The project whose pages are being drawn; `scoped` addresses its routes. */
export function setApiProject(id: string | null): void {
  project = id;
}

/** A route of the current project: `scoped(API.inbox)` is `/api/p/<id>/inbox`. Outside a project it names no project, and the server answers 404. */
export function scoped(route: string): string {
  return projectApi(project ?? "none", route);
}
const lockListeners = new Set<() => void>();

/** Called when the server no longer knows this page's session, e.g. after a restart. */
export function onLocked(listener: () => void): () => void {
  lockListeners.add(listener);
  return () => void lockListeners.delete(listener);
}

async function handle<S extends z.ZodType>(response: Response, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ApiFailure(response.status, "failed", `the server answered ${response.status} without JSON`);
  }
  if (!response.ok) {
    const error = ApiErrorSchema.safeParse(body);
    // Asking for the session is how a page finds out whether it is let in: a no there is an answer, not a loss.
    if (response.status === 401 && !new URL(response.url).pathname.startsWith(API.session)) for (const listener of lockListeners) listener();
    throw new ApiFailure(response.status, error.success ? error.data.error.kind : "failed", error.success ? error.data.error.message : `the server answered ${response.status}`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    console.error("Response does not match the shared model", parsed.error);
    throw new ApiFailure(response.status, "failed", "the server sent something this page does not understand; rebuild the web app");
  }
  return parsed.data;
}

export async function getJson<S extends z.ZodType>(url: string, schema: S, signal?: AbortSignal): Promise<z.output<S>> {
  return handle(await fetch(url, { credentials: "same-origin", headers: { accept: "application/json" }, signal: signal ?? null }), schema);
}

/**
 * Sends a mutation. Every route that changes something goes through here: it
 * adds the session's CSRF token, which the server requires beside the cookie.
 */
export async function postJson<S extends z.ZodType>(url: string, body: unknown, schema: S): Promise<z.output<S>> {
  const send = (): Promise<Response> => {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
    if (csrfToken !== null) headers[CSRF_HEADER] = csrfToken;
    return fetch(url, { method: "POST", credentials: "same-origin", headers, body: JSON.stringify(body) });
  };
  let response = await send();
  if (response.status === 403 && url !== API.session) {
    // The server may have restarted under this page: the cookie still lets it in, but the CSRF token is
    // new with every launch. A refused mutation did nothing, so with the new token it is sent once more.
    const before = csrfToken;
    const session = await currentSession().catch(() => null);
    if (session !== null && session.csrfToken !== before) response = await send();
  }
  return handle(response, schema);
}

/** Signs in with the secret from the link `serve` opens; the server answers with the session cookie. */
export async function signIn(token: string): Promise<Session> {
  const session = await postJson(API.session, { token }, SessionSchema);
  csrfToken = session.csrfToken;
  return session;
}

/** The session of a page that already holds the cookie; null when it does not. */
export async function currentSession(): Promise<Session | null> {
  try {
    const session = await getJson(API.session, SessionSchema);
    csrfToken = session.csrfToken;
    return session;
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 401) return null;
    throw e;
  }
}
