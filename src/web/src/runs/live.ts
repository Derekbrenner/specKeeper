/**
 * What the server's event stream has said about runs since this page opened
 * (UI-06). One store for the whole page: the activity view lays it over what
 * it fetched, and the shell and the inbox ask it whether a run is at work.
 *
 * It only ever holds what the server sent. A run the page has not heard of
 * since it connected is not here: lists are fetched, and this is laid on top.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import type { RunSummary } from "../../../runs/schema.ts";
import { API, MAX_RUN_PAGE } from "../../../server/shared/api.ts";
import { RunListResponseSchema } from "../../../server/shared/model.ts";
import type { ServerEvent } from "../../../server/shared/model.ts";
import { getJson, scoped } from "../api.ts";

export interface LiveRuns {
  /** The newest state of each run heard of. */
  readonly runs: ReadonlyMap<string, RunSummary>;
  /** Runs whose records were purged. */
  readonly removed: ReadonlySet<string>;
  /** Counts up whenever a list of runs may have changed: a run appeared, ended or was removed. A step forward does not count. */
  readonly changes: number;
  /** Runs at work now, leaving out those that have only just started. */
  readonly running: readonly RunSummary[];
}

/**
 * Most runs are one write and over in milliseconds: a confirm in the inbox is
 * one. They are not announced as "in progress" unless they last this long.
 */
const ANNOUNCE_AFTER_MS = 600;

let state: LiveRuns = { runs: new Map(), removed: new Set(), changes: 0, running: [] };
const firstSeen = new Map<string, number>();
const listeners = new Set<() => void>();

function set(next: Omit<LiveRuns, "running">): void {
  const now = Date.now();
  const running = [...next.runs.values()].filter((r) => r.outcome === "running" && now - (firstSeen.get(r.id) ?? 0) >= ANNOUNCE_AFTER_MS);
  state = { ...next, running };
  for (const listener of listeners) listener();
}

export function applyRunEvent(event: Extract<ServerEvent, { type: "run" | "run-removed" }>): void {
  const runs = new Map(state.runs);
  const removed = new Set(state.removed);
  let { changes } = state;
  if (event.type === "run-removed") {
    runs.delete(event.id);
    removed.add(event.id);
    firstSeen.delete(event.id);
    changes += 1;
  } else {
    const before = runs.get(event.run.id);
    if (!before || before.outcome !== event.run.outcome) changes += 1;
    if (!before && event.run.outcome === "running") {
      firstSeen.set(event.run.id, Date.now());
      window.setTimeout(() => set(state), ANNOUNCE_AFTER_MS + 20);
    }
    runs.set(event.run.id, event.run);
    removed.delete(event.run.id);
  }
  set({ runs, removed, changes });
}

/**
 * Called when the event stream (re)connects: whatever was said before may be
 * out of date, so it is dropped, and the runs at work now are asked for. The
 * server watches before it says hello, so nothing between the two is missed.
 */
export function resetLiveRuns(): void {
  firstSeen.clear();
  set({ runs: new Map(), removed: new Set(), changes: state.changes + 1 });
  getJson(scoped(`${API.runs}?outcome=running&limit=${MAX_RUN_PAGE}`), RunListResponseSchema)
    .then((page) => {
      const runs = new Map(state.runs);
      // An event that arrived meanwhile is newer than this answer.
      for (const run of page.runs) if (!runs.has(run.id) && !state.removed.has(run.id)) runs.set(run.id, run);
      set({ runs, removed: state.removed, changes: state.changes + 1 });
    })
    .catch(() => {});
}

export function useLiveRuns(): LiveRuns {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => state,
  );
}

/** The time, ticking each second while `active`: for the elapsed time of a running run. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}
