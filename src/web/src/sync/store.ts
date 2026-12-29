/**
 * Automatic sync's state as the server last said it (UI-09): one store for
 * the page, so the shell, Activity and the Start page say the same thing.
 * The server sends an `automatic-sync` event whenever it changes; when the
 * event stream (re)connects, it is asked for.
 */
import { useSyncExternalStore } from "react";
import { API } from "../../../server/shared/api.ts";
import { SyncStatusSchema } from "../../../server/shared/model.ts";
import type { AutomaticSync } from "../../../server/shared/model.ts";
import { getJson, scoped } from "../api.ts";

export interface AutomaticState {
  /** Null until the server has said. */
  readonly status: AutomaticSync | null;
  /** Counts up with every change, for whoever fetches something that depends on it. */
  readonly changes: number;
}

let state: AutomaticState = { status: null, changes: 0 };
const listeners = new Set<() => void>();

export function applyAutomatic(status: AutomaticSync | null): void {
  state = { status, changes: state.changes + 1 };
  for (const listener of listeners) listener();
}

/** On (re)connecting, and for another project: what was heard before is dropped, and the state is asked for. */
export function resetAutomatic(): void {
  const asked = state.changes + 1;
  applyAutomatic(null);
  getJson(scoped(API.syncStatus), SyncStatusSchema)
    // An event that arrived meanwhile is newer than this answer.
    .then((sync) => (state.changes === asked ? applyAutomatic(sync.automatic) : undefined))
    .catch(() => {});
}

export function useAutomatic(): AutomaticState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => state,
  );
}
