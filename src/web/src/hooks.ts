import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { z } from "zod";
import { API } from "../../server/shared/api.ts";
import { ServerEventSchema, SessionSchema } from "../../server/shared/model.ts";
import { ApiFailure, getJson, scoped, setApiProject } from "./api.ts";
import { formatAppRoute, formatRoute, parseAppRoute, setRouteProject } from "./router.ts";
import { applyRunEvent, resetLiveRuns } from "./runs/live.ts";
import { applyAutomatic, resetAutomatic } from "./sync/store.ts";
import type { AppRoute, Route } from "./router.ts";

// --- Route -------------------------------------------------------------------

const routeListeners = new Set<() => void>();
let currentHash = window.location.hash;
let currentRoute = parseAppRoute(currentHash);

/** Links and requests made from here on are the current project's. */
function enter(route: AppRoute): void {
  const project = route.at === "project" ? route.project : null;
  setRouteProject(project);
  setApiProject(project);
}
enter(currentRoute);

function syncRoute(): void {
  if (window.location.hash === currentHash) return;
  currentHash = window.location.hash;
  currentRoute = parseAppRoute(currentHash);
  enter(currentRoute);
  for (const listener of routeListeners) listener();
}
window.addEventListener("hashchange", syncRoute);

export function useAppRoute(): AppRoute {
  return useSyncExternalStore(
    (listener) => {
      routeListeners.add(listener);
      return () => void routeListeners.delete(listener);
    },
    () => currentRoute,
  );
}

function go(hash: string, replace: boolean | undefined): void {
  if (hash === window.location.hash) return;
  if (replace) window.history.replaceState(null, "", hash);
  else window.history.pushState(null, "", hash);
  syncRoute();
}

/** Goes to a route of the current project. `replace` keeps the browser's back button for real navigation. */
export function navigate(route: Route, options: { replace?: boolean } = {}): void {
  go(formatRoute(route), options.replace);
}

/** Goes to the project list, the add page or another project. */
export function navigateApp(route: AppRoute, options: { replace?: boolean } = {}): void {
  go(formatAppRoute(route), options.replace);
}

// --- Data --------------------------------------------------------------------

export interface Resource<T> {
  /** The latest answer, kept while a newer one loads so the page does not blink. */
  readonly data: T | null;
  /** The URL `data` answers. Differs from the wanted URL while loading. */
  readonly url: string | null;
  readonly error: string | null;
  readonly loading: boolean;
}

/**
 * Fetches `url` and again whenever `revision` changes. `null` fetches nothing.
 */
export function useResource<S extends z.ZodType>(url: string | null, schema: S, revision: string): Resource<z.output<S>> {
  const [state, setState] = useState<Resource<z.output<S>>>({ data: null, url: null, error: null, loading: url !== null });
  const schemaRef = useRef(schema);
  useEffect(() => {
    if (url === null) {
      setState({ data: null, url: null, error: null, loading: false });
      return;
    }
    const abort = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    getJson(url, schemaRef.current, abort.signal)
      .then((data) => setState({ data, url, error: null, loading: false }))
      .catch((e: unknown) => {
        if (abort.signal.aborted) return;
        const message = e instanceof ApiFailure || e instanceof Error ? e.message : String(e);
        setState((s) => ({ data: e instanceof ApiFailure && e.status === 404 ? null : s.data, url: s.url, error: message, loading: false }));
      });
    return () => abort.abort();
  }, [url, revision]);
  return state;
}

/**
 * The revision of a project's spec files, pushed by the server over that
 * project's own event stream. Changes when a file is
 * edited on disk; everything fetched with `useResource` then loads again in
 * place, so the reader keeps their scroll position and selection (UI-01).
 *
 * The same stream carries what runs are doing (UI-06) and the state of
 * automatic sync (UI-09). Those go to the stores in runs/live.ts and
 * sync/store.ts and change no revision.
 */
export function useRevision(project: string | null): { revision: string; live: boolean } {
  const [revision, setRevision] = useState("");
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (project === null) return;
    // What was heard about another project's runs is not this one's.
    resetLiveRuns();
    resetAutomatic();
    let source: EventSource | null = null;
    let retry: number | null = null;
    let closed = false;
    const onEvent = (event: MessageEvent<string>): void => {
      try {
        const parsed = ServerEventSchema.safeParse(JSON.parse(event.data));
        if (!parsed.success) return;
        const data = parsed.data;
        if (data.type === "run" || data.type === "run-removed") return applyRunEvent(data);
        if (data.type === "automatic-sync") return applyAutomatic(data.status);
        setRevision(data.revision);
        if (data.type === "hello") {
          resetLiveRuns();
          resetAutomatic();
        }
      } catch {
        // Not for this page.
      }
    };
    const open = (): void => {
      source = new EventSource(scoped(API.events));
      source.addEventListener("hello", onEvent);
      source.addEventListener("specs-changed", onEvent);
      source.addEventListener("run", onEvent);
      source.addEventListener("run-removed", onEvent);
      source.addEventListener("automatic-sync", onEvent);
      source.onopen = () => setLive(true);
      source.onerror = () => {
        setLive(false);
        // A dropped connection reconnects by itself. A refused one does not: the
        // server was restarted, or is gone. Asking for the session tells which;
        // a 401 shows the sign-in screen (see onLocked).
        if (source?.readyState !== EventSource.CLOSED || closed) return;
        getJson(API.session, SessionSchema).catch(() => {});
        retry = window.setTimeout(open, 2000);
      };
    };
    open();
    return () => {
      closed = true;
      if (retry !== null) window.clearTimeout(retry);
      source?.close();
    };
  }, [project]);
  return { revision, live };
}

// --- Small things ------------------------------------------------------------

/** Copies text and reports for a moment that it did. */
export function useCopy(): { copied: string | null; copy: (text: string) => void } {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const copy = useCallback((text: string) => {
    const done = (): void => {
      setCopied(text);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(null), 1600);
    };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => {});
  }, []);
  useEffect(() => () => void (timer.current !== null && window.clearTimeout(timer.current)), []);
  return { copied, copy };
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", listener);
      return () => list.removeEventListener("change", listener);
    },
    () => window.matchMedia(query).matches,
  );
}

export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}
