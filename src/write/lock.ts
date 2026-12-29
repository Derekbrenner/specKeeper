import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { SpecLocation } from "../documents/index.ts";
import { LOCAL_DIR } from "../project/index.ts";
import { readIfExists } from "./atomic.ts";
import { checkWritePath } from "./paths.ts";

export const LOCK_PATH = `${LOCAL_DIR}/lock`;

const LockSchema = z.object({ pid: z.int().positive(), command: z.string(), started: z.string(), token: z.string() });
type LockContent = z.infer<typeof LockSchema>;

/** Another writing command is running in this project (APP-05). */
export class LockHeldError extends Error {
  /** The holder's process ID; null when the lock file cannot be read. */
  readonly pid: number | null;

  constructor(holder: LockContent | null) {
    super(
      holder
        ? `another writing command is running in this project: ${holder.command}, process ${holder.pid}, since ${holder.started}`
        : `another writing command is starting in this project (${LOCK_PATH} is not readable yet); try again`,
    );
    this.pid = holder?.pid ?? null;
  }
}

/** Proof that this process holds the project's lock. */
export interface ProjectLock {
  readonly projectRoot: string;
  readonly command: string;
  /** True when a lock left by a dead process was removed to get this one. */
  readonly recovered: boolean;
  /** Identifies this lock among all there ever were. */
  readonly token: string;
  isHeld(): boolean;
  release(): void;
}

/** Tokens of locks this process holds. A lock with our process ID and another token is from an earlier process. */
const held = new Set<string>();

function isAlive(holder: LockContent): boolean {
  if (holder.pid === process.pid) return held.has(holder.token);
  try {
    process.kill(holder.pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists and belongs to someone else.
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function parseLock(text: string): LockContent | null {
  try {
    return LockSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Whether the lock with this token is still held, by this process or another. Only reads. */
export function isLockLive(location: SpecLocation, token: string): boolean {
  if (held.has(token)) return true;
  const bytes = readIfExists(join(location.projectRoot, LOCK_PATH));
  const holder = bytes === null ? null : parseLock(new TextDecoder().decode(bytes));
  return holder !== null && holder.token === token && isAlive(holder);
}

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === "ENOENT";

/** An unreadable lock this old was left by a process killed while creating it. */
const UNREADABLE_IS_STALE_MS = 10_000;

/**
 * Takes the project's lock or throws `LockHeldError` with the holder's
 * process ID. Never waits. A lock whose process is gone is removed.
 */
export function acquireLock(location: SpecLocation, command: string): ProjectLock {
  const file = checkWritePath(location, LOCK_PATH, "state");
  const directory = dirname(file);
  const madeLocal = !existsSync(directory);
  const madeState = !existsSync(dirname(directory));
  const token = randomUUID();
  const content = JSON.stringify({ pid: process.pid, command, started: new Date().toISOString(), token }) + "\n";
  let recovered = false;

  const release = (): void => {
    if (!held.delete(token)) return;
    try {
      if (parseLock(readFileSync(file, "utf8"))?.token === token) rmSync(file, { force: true });
      // Leave no empty directories behind in a project that had none.
      if (madeLocal) rmdirSync(directory);
      if (madeState) rmdirSync(dirname(directory));
    } catch {
      // The lock is gone already, or the directories are in use.
    }
  };

  for (let attempt = 0; attempt < 20; attempt += 1) {
    mkdirSync(directory, { recursive: true });
    try {
      writeFileSync(file, content, { flag: "wx" });
      held.add(token);
      return { projectRoot: location.projectRoot, command, recovered, token, isHeld: () => held.has(token), release };
    } catch (e) {
      if (isMissing(e)) continue; // The directory was tidied away in between.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const aside = `${file}.${token}.stale`;
    try {
      const age = Date.now() - statSync(file).mtimeMs;
      const text = readFileSync(file, "utf8");
      const holder = parseLock(text);
      if (holder ? isAlive(holder) : age < UNREADABLE_IS_STALE_MS) throw new LockHeldError(holder);
      // Move the stale lock aside and make sure it is the one just judged: a
      // competing process may have recovered it first and taken a new one.
      renameSync(file, aside);
      const moved = readFileSync(aside, "utf8");
      if (moved !== text) {
        renameSync(aside, file);
        throw new LockHeldError(parseLock(moved));
      }
      rmSync(aside, { force: true });
      recovered = true;
    } catch (e) {
      if (!isMissing(e)) throw e; // Otherwise it was released in between: try again.
    }
  }
  throw new LockHeldError(null);
}

/** Runs `work` while holding the project's lock. */
export async function withProjectLock<T>(
  location: SpecLocation,
  command: string,
  work: (lock: ProjectLock) => Promise<T>,
): Promise<T> {
  const lock = acquireLock(location, command);
  try {
    return await work(lock);
  } finally {
    lock.release();
  }
}

/**
 * The lock another live process holds, for a process that works for it: the
 * holder passes its token on (`speckeeper describe` to the MCP server it
 * starts), and the helper's writes then count as the holder's. Null when no
 * such lock is held. Releasing it does nothing: it is the holder's to release.
 */
export function adoptLock(location: SpecLocation, token: string): ProjectLock | null {
  if (token === "" || !isLockLive(location, token)) return null;
  return { projectRoot: location.projectRoot, command: "adopted", recovered: false, token, isHeld: () => isLockLive(location, token), release: () => {} };
}
