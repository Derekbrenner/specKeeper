import { randomBytes } from "node:crypto";
import { existsSync, rmSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseAddress } from "../documents/index.ts";
import type { SpecLocation } from "../documents/index.ts";
import { LOCAL_DIR } from "../project/index.ts";
import { isLockLive, readIfExists, replaceFile } from "../write/index.ts";
import { RUN_ID_PATTERN, RunRecordSchema, runDetail, runSummary } from "./schema.ts";
import type { RunDetail, RunOutcome, RunRecord, RunSummary, RunTrigger } from "./schema.ts";

export const RUNS_DIR = `${LOCAL_DIR}/runs`;
const recordPath = (id: string): string => `${RUNS_DIR}/${id}.json`;
const cancelPath = (id: string): string => `${RUNS_DIR}/${id}.cancel`;

let lastStamp = 0;
/** A new ID. Two in the same millisecond, or under a test's fixed clock, still sort in the order made. */
export function newRunId(time: Date): string {
  const now = time.getTime();
  lastStamp = now <= lastStamp && lastStamp - now < 1000 ? lastStamp + 1 : now;
  return `${new Date(lastStamp).toISOString().replace(/[-:.]/g, "")}-${randomBytes(3).toString("hex")}`;
}

/** Replaces the record whole, by rename, so a reader sees the old one or the new one. Only the run itself calls this. */
export function saveRecord(location: SpecLocation, record: RunRecord): void {
  // Local files stay out of Git even where `init` has not been run.
  const ignore = `${LOCAL_DIR}/.gitignore`;
  if (!existsSync(join(location.projectRoot, ignore))) replaceFile(location, ignore, "state", null, Buffer.from("*\n", "utf8"));
  const path = recordPath(record.id);
  const base = readIfExists(join(location.projectRoot, path));
  if (replaceFile(location, path, "state", base, Buffer.from(JSON.stringify(record, null, 2) + "\n", "utf8")) === "changed") {
    throw new Error(`the run record ${path} was changed by something else`);
  }
}

/** Why a record cannot be shown: written by a newer version, or damaged. */
export interface UnreadableRun {
  readonly id: string;
  readonly message: string;
}

async function load(location: SpecLocation, id: string): Promise<RunRecord | UnreadableRun | null> {
  let text: string;
  try {
    text = await readFile(join(location.projectRoot, recordPath(id)), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return { id, message: `cannot be read: ${(e as NodeJS.ErrnoException).code ?? "error"}` };
  }
  try {
    const parsed = RunRecordSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return { id, message: `not a run record this version knows: ${parsed.error.issues[0]!.path.join(".")}: ${parsed.error.issues[0]!.message}` };
    return parsed.data.id === id ? parsed.data : { id, message: "holds the record of another run" };
  } catch {
    return { id, message: "not JSON" };
  }
}

const isRecord = (r: RunRecord | UnreadableRun | null): r is RunRecord => r !== null && "schema" in r;

/** The record with its true outcome: one left as running whose lock is gone was interrupted. */
async function read(location: SpecLocation, id: string): Promise<RunRecord | UnreadableRun | null> {
  const record = await load(location, id);
  if (!isRecord(record) || record.outcome !== "running" || isLockLive(location, record.process.lock)) return record;
  // It may have finished between the two looks. A run saves its end before it lets go of the lock.
  const again = await load(location, id);
  if (!isRecord(again) || again.outcome !== "running") return again;
  return { ...again, outcome: "interrupted", outcomeReason: "the process stopped before the run finished" };
}

/** IDs of all records, newest first. */
async function runIds(location: SpecLocation): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(join(location.projectRoot, RUNS_DIR));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((n) => (n.endsWith(".json") && RUN_ID_PATTERN.test(n.slice(0, -5)) ? [n.slice(0, -5)] : [])).sort().reverse();
}

export interface RunFilter {
  readonly command?: string | undefined;
  /** Any of these. */
  readonly outcomes?: readonly RunOutcome[] | undefined;
  readonly trigger?: RunTrigger | undefined;
  /** A document's ID or its path. */
  readonly document?: string | undefined;
  /** A rule's address: runs that changed it or its tags, or were interrupted while changing it. */
  readonly rule?: string | undefined;
}

export function matchesRun(record: RunRecord, filter: RunFilter): boolean {
  const { command, outcomes, trigger, document, rule } = filter;
  if (command !== undefined && record.command !== command) return false;
  if (outcomes !== undefined && !outcomes.includes(record.outcome)) return false;
  if (trigger !== undefined && record.trigger !== trigger) return false;
  const touched = [...record.touched, ...(record.pendingWrite?.touched ?? [])];
  // A run that only tagged the rule changed none of its words, and names it in what it wrote.
  if (rule !== undefined && !touched.some((t) => t.address === rule) && !(record.write.rules.tagged ?? []).includes(rule)) return false;
  if (document !== undefined) {
    const named =
      record.documents.some((d) => d.id === document || d.path === document) ||
      record.write.filesWritten.includes(document) ||
      record.write.filesSkipped.some((f) => f.path === document) ||
      touched.some((t) => parseAddress(t.address)?.documentId === document);
    if (!named) return false;
  }
  return true;
}

export interface RunQuery extends RunFilter {
  /** At most this many. Default all. */
  readonly limit?: number | undefined;
  /** Only runs older than this one: the `next` of the page before. */
  readonly before?: string | undefined;
}

export interface RunPage {
  /** Newest first. */
  readonly runs: readonly RunSummary[];
  /** Pass as `before` for the next page; null when there is no more. */
  readonly next: string | null;
  /** Records met on the way that cannot be shown. */
  readonly unreadable: readonly UnreadableRun[];
}

/** Lists runs, newest first. Reads no more records than it needs. */
export async function listRuns(location: SpecLocation, query: RunQuery = {}): Promise<RunPage> {
  const { limit = Infinity, before } = query;
  const runs: RunSummary[] = [];
  const unreadable: UnreadableRun[] = [];
  for (const id of await runIds(location)) {
    if (before !== undefined && id >= before) continue;
    const record = await read(location, id);
    if (record === null) continue;
    if (!isRecord(record)) unreadable.push(record);
    else if (matchesRun(record, query)) {
      if (runs.length >= limit) return { runs, next: runs.at(-1)?.id ?? null, unreadable };
      runs.push(runSummary(record));
    }
  }
  return { runs, next: null, unreadable };
}

/** One run with its diff; null when there is no such record. Throws when it cannot be read. */
export async function getRun(location: SpecLocation, id: string): Promise<RunDetail | null> {
  if (!RUN_ID_PATTERN.test(id)) return null;
  const record = await read(location, id);
  if (record === null) return null;
  if (!isRecord(record)) throw new Error(`run ${id}: ${record.message}`);
  return runDetail(record);
}

/**
 * Asks a running run to stop, from this process or another. The run notices
 * at its next check and ends as cancelled, unless its work is already done.
 */
export async function requestCancel(location: SpecLocation, id: string): Promise<"requested" | "not-running" | "not-found"> {
  const run = await getRun(location, id);
  if (run === null) return "not-found";
  if (run.outcome !== "running") return "not-running";
  replaceFile(location, cancelPath(id), "state", null, Buffer.from(""));
  const now = await getRun(location, id);
  if (now?.outcome === "running") return "requested";
  // The run ended meanwhile, and would not tidy this away.
  clearCancel(location, id);
  // It was running when asked and has stopped as cancelled since: it saw the
  // request before this second look, so the request was made, and kept.
  return now?.outcome === "cancelled" ? "requested" : "not-running";
}

export const isCancelRequested = (location: SpecLocation, id: string): boolean => existsSync(join(location.projectRoot, cancelPath(id)));
export const clearCancel = (location: SpecLocation, id: string): void => rmSync(join(location.projectRoot, cancelPath(id)), { force: true });

export type RunEvent =
  /** A run started, moved on or ended. */
  | { readonly type: "run"; readonly run: RunSummary }
  /** Its record was purged. */
  | { readonly type: "removed"; readonly id: string };

export interface RunWatch {
  /** Resolves once changes are being noticed: list the runs after this and nothing is missed. */
  readonly ready: Promise<void>;
  readonly close: () => void;
}

/**
 * Reports changes to run records made by any process. A file-system watcher
 * makes it prompt where there is one, and polling makes it certain. Only new
 * and running records are read again. One watch can serve every open page.
 */
export function watchRuns(location: SpecLocation, listener: (event: RunEvent) => void, options: { readonly pollMs?: number } = {}): RunWatch {
  /** Last seen content of each record; null once it can no longer change. */
  const known = new Map<string, string | null>();
  let baseline = true;
  let closed = false;
  let watcher: FSWatcher | null = null;
  let soon: NodeJS.Timeout | null = null;
  let busy = false;
  let again = false;

  const attach = (): void => {
    if (watcher || closed) return;
    try {
      watcher = watch(join(location.projectRoot, RUNS_DIR), () => {
        soon ??= setTimeout(() => {
          soon = null;
          void check();
        }, 30);
        soon.unref();
      });
      watcher.on("error", detach);
      watcher.unref();
    } catch {
      watcher = null; // No runs yet.
    }
  };
  const detach = (): void => {
    watcher?.close();
    watcher = null;
  };

  const look = async (): Promise<void> => {
    attach();
    const ids = await runIds(location);
    if (ids.length === 0) detach(); // The directory may be gone, and a new one needs a new watcher.
    const present = new Set(ids);
    const events: RunEvent[] = [];
    for (const id of [...known.keys()]) {
      if (present.has(id)) continue;
      known.delete(id);
      events.push({ type: "removed", id });
    }
    for (const id of ids.reverse()) {
      if (known.get(id) === null) continue;
      const record = await read(location, id);
      if (!isRecord(record)) continue;
      const text = JSON.stringify(record);
      if (known.get(id) === text) continue;
      known.set(id, record.outcome === "running" ? text : null);
      events.push({ type: "run", run: runSummary(record) });
    }
    if (!baseline) for (const event of events) if (!closed) listener(event);
    baseline = false;
  };

  const check = async (): Promise<void> => {
    if (closed) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      do {
        again = false;
        await look();
      } while (again && !closed);
    } catch {
      // Tried again at the next poll.
    } finally {
      busy = false;
    }
  };

  const ready = check();
  const timer = setInterval(() => void check(), options.pollMs ?? 500);
  timer.unref();
  return {
    ready,
    close: () => {
      closed = true;
      clearInterval(timer);
      if (soon) clearTimeout(soon);
      detach();
    },
  };
}
