/**
 * The project as the server sees it: the current snapshot, rebuilt when the
 * files behind it change, and a way to hear about changes. It reads through
 * the same functions the CLI uses and never writes.
 *
 * Two things change, and they are told apart. A snapshot's revision covers
 * the spec files, the evidence, project.toml, the plans, the code the evidence cites
 * (a rule's implementation status is read from it) and which run touched
 * which rule (`Rule.runs`); a change to it is `specs-changed`. A run moving on changes
 * no snapshot: `watchRuns` reports it, per run.
 */
import { createHash } from "node:crypto";
import { watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { loadSpecSet } from "../documents/index.ts";
import { loadEvidence } from "../evidence/index.ts";
import { ANSWERS_PATH, PLANS_DIR } from "../plans/index.ts";
import { CONFIG_PATH, EVIDENCE_DIR, relativePathProblem } from "../project/index.ts";
import { citedPaths } from "../requirements/index.ts";
import { SESSIONS_DIR } from "../sessions/index.ts";
import type { SpecLocation } from "../documents/index.ts";
import { watchRuns } from "../runs/index.ts";
import type { RunEvent, RunWatch } from "../runs/index.ts";
import { loadExtras } from "./extras.ts";
import { openRunIndex } from "./run-history.ts";
import type { RunHistory } from "./run-history.ts";
import { buildSnapshot } from "./snapshot.ts";
import type { Snapshot } from "./snapshot.ts";

/**
 * A fingerprint of everything a snapshot is read from: the spec files, the
 * evidence files and project.toml, and the plans in plans/, which pages show
 * beside it, by name, size and modification time. Cheap
 * enough to take on every request; it changes when one of them is edited,
 * added, removed or renamed. Run records are not part of it: a snapshot's
 * revision adds `RunHistory.revision` (runs.ts), which leaves a run's
 * progress out.
 */
export async function specRevision(location: SpecLocation): Promise<string> {
  const hash = createHash("sha256");
  const file = async (path: string): Promise<void> => {
    try {
      const s = await stat(join(location.projectRoot, path));
      hash.update(`${path}\0${s.size}\0${s.mtimeMs}\0${s.ino}\0`);
    } catch {
      hash.update(`${path}\0gone\0`);
    }
  };
  const walk = async (relative: string, extension: string, deep: boolean): Promise<void> => {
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
        if (deep && !entry.name.startsWith(".")) await walk(path, extension, deep);
      } else if (entry.name.toLowerCase().endsWith(extension)) await file(path);
    }
  };
  await walk(location.specRoot.replace(/\/+$/, ""), ".md", true);
  await walk(EVIDENCE_DIR, ".json", false);
  await file(CONFIG_PATH);
  await walk(PLANS_DIR, ".md", false);
  await file(ANSWERS_PATH);
  return hash.digest("hex").slice(0, 16);
}

/** The most cited files whose state is part of a revision. Beyond it, a change to the others shows at the next change of anything else. */
const MAX_WATCHED_CITED = 5000;

/**
 * A fingerprint of what implementation status is read from beside the spec
 * and evidence files: the code and test files the evidence cites, as they are
 * in the working tree, and which sessions are stored on this machine. A cited
 * line that is edited or deleted makes a rule `stale`, and a purge makes a
 * session citation unavailable; neither touches a spec or evidence file.
 *
 * The cited paths are read from the evidence only when an evidence file has
 * changed; otherwise this is one `stat` per cited file.
 */
export function openCitedRevision(location: SpecLocation): () => Promise<string> {
  let known: { readonly evidence: string; readonly paths: readonly string[] } | null = null;
  const stamp = async (path: string): Promise<string> => {
    try {
      const s = await stat(join(location.projectRoot, path));
      return `${path}\0${s.size}\0${s.mtimeMs}\0${s.ino}\0`;
    } catch {
      return `${path}\0gone\0`;
    }
  };
  const names = async (dir: string): Promise<string[]> => {
    try {
      return (await readdir(join(location.projectRoot, dir))).filter((n) => n.endsWith(".json")).sort().map((n) => `${dir}/${n}`);
    } catch {
      return [];
    }
  };
  return async () => {
    const hash = createHash("sha256");
    const evidence = (await Promise.all((await names(EVIDENCE_DIR)).map(stamp))).join("");
    if (known?.evidence !== evidence) {
      let paths: string[] = [];
      try {
        const evidenceNow = await loadEvidence(location.projectRoot);
        // Code only the domain model cites is watched too, so that World is taken again when it changes.
        const model = [...evidenceNow.values()].flatMap((e) => (e.ok && e.file.domain ? [...Object.values(e.file.domain.concepts), ...Object.values(e.file.domain.transitions)].flatMap((entry) => entry.sources.map((src) => src.path)) : []));
        paths = [...new Set([...citedPaths(evidenceNow), ...model])].filter((p) => relativePathProblem(p) === null).sort().slice(0, MAX_WATCHED_CITED);
      } catch {
        // Evidence that cannot be read cites nothing that can be watched.
      }
      known = { evidence, paths };
    }
    if (known.paths.length === 0) hash.update("none");
    for (const s of await Promise.all(known.paths.map(stamp))) hash.update(s);
    for (const session of await names(SESSIONS_DIR)) hash.update(`${session}\0`);
    return hash.digest("hex").slice(0, 8);
  };
}

export interface WorkspaceOptions {
  readonly location: SpecLocation;
  /** How often to look for changes while someone is listening, in milliseconds. Default 1000. */
  readonly pollMs?: number;
}

export interface Workspace {
  readonly location: SpecLocation;
  /** The snapshot of the files as they are now. */
  readonly snapshot: () => Promise<Snapshot>;
  /** Which run touched which rule, as the run records have it now. */
  readonly runHistory: () => Promise<RunHistory>;
  /**
   * Reports every run that starts, moves on, ends or is purged, whichever
   * process runs it. Await `ready`, then list the runs, and nothing is missed.
   */
  readonly watchRuns: (listener: (event: RunEvent) => void) => RunWatch;
  /** Calls `listener` with the new revision whenever spec files, evidence, project.toml, plans or the rules' run history change. Returns how to stop. */
  readonly subscribe: (listener: (revision: string) => void) => () => void;
  /** Looks for a change now instead of at the next poll. Called after an action that wrote. */
  readonly refresh: () => void;
  readonly close: () => void;
}

export function openWorkspace(options: WorkspaceOptions): Workspace {
  const { location } = options;
  const runs = openRunIndex(location);
  const cited = openCitedRevision(location);
  let cached: Snapshot | null = null;
  let building: { readonly revision: string; readonly snapshot: Promise<Snapshot> } | null = null;

  /** The revision of a snapshot taken now, with the run history that belongs to it. */
  const state = async (): Promise<{ revision: string; history: RunHistory }> => {
    const [specs, code, history] = await Promise.all([specRevision(location), cited(), runs.history()]);
    return { revision: history.revision === "" ? `${specs}.${code}` : `${specs}.${code}-${history.revision}`, history };
  };

  const snapshot = async (): Promise<Snapshot> => {
    // The revision is taken first: a file edited during the read gives a newer
    // revision next time, and the snapshot is rebuilt.
    const { revision, history } = await state();
    if (cached && cached.revision === revision) return cached;
    if (building?.revision !== revision) {
      const build = async (): Promise<Snapshot> => {
        const set = await loadSpecSet(location);
        cached = buildSnapshot(set, location, { revision, extras: await loadExtras(location, set, history) });
        return cached;
      };
      const mine = { revision, snapshot: build() };
      building = mine;
      const done = (): void => {
        if (building === mine) building = null;
      };
      mine.snapshot.then(done, done);
    }
    return building.snapshot;
  };

  // Change notification. A file-system watcher makes it prompt where the
  // platform has one; polling the revision makes it certain. Both are idle
  // while nobody listens.
  const listeners = new Set<(revision: string) => void>();
  let lastRevision: string | null = null;
  let checking = false;
  let timer: NodeJS.Timeout | null = null;
  let watcher: FSWatcher | null = null;
  let debounce: NodeJS.Timeout | null = null;

  const check = (): void => {
    if (checking || listeners.size === 0) return;
    checking = true;
    state()
      .then(({ revision }) => {
        if (revision === lastRevision) return;
        const first = lastRevision === null;
        lastRevision = revision;
        if (!first) for (const listener of [...listeners]) listener(revision);
      })
      .catch(() => {})
      .finally(() => {
        checking = false;
      });
  };

  const start = (): void => {
    lastRevision = null;
    check();
    timer = setInterval(check, options.pollMs ?? 1000);
    timer.unref();
    try {
      watcher = watch(join(location.projectRoot, location.specRoot), { recursive: true }, () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(check, 60);
        debounce.unref();
      });
      watcher.on("error", () => {});
      watcher.unref();
    } catch {
      watcher = null; // No spec root yet, or no recursive watching here. Polling covers it.
    }
  };

  const stop = (): void => {
    if (timer) clearInterval(timer);
    if (debounce) clearTimeout(debounce);
    watcher?.close();
    timer = null;
    debounce = null;
    watcher = null;
  };

  return {
    location,
    snapshot,
    runHistory: runs.history,
    watchRuns: (listener) => watchRuns(location, listener, { pollMs: Math.min(options.pollMs ?? 500, 500) }),
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => {
        if (listeners.delete(listener) && listeners.size === 0) stop();
      };
    },
    refresh: check,
    close: () => {
      listeners.clear();
      stop();
    },
  };
}
