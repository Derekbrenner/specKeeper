import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { SpecLocation } from "../documents/index.ts";
import { LOCAL_DIR } from "../project/index.ts";
import { LOCK_PATH, checkWritePath, withProjectLock } from "../write/index.ts";
import { RUN_ID_PATTERN } from "./schema.ts";

/** What `.speckeeper/local/` holds, leaving out the lock. */
export interface LocalContents {
  readonly files: number;
  readonly bytes: number;
  /** How many of the files are run records. */
  readonly runs: number;
  /** Names directly below `.speckeeper/local/`. */
  readonly entries: readonly string[];
}

export function localContents(location: SpecLocation): LocalContents {
  // Also refuses a `.speckeeper` or `local` that is a symbolic link.
  checkWritePath(location, LOCK_PATH, "state");
  const lock = LOCK_PATH.slice(LOCAL_DIR.length + 1);
  let files = 0;
  let bytes = 0;
  let runs = 0;
  const list = (path: string) => {
    try {
      return readdirSync(path, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };
  const walk = (path: string, isRuns: boolean): void => {
    for (const entry of list(path)) {
      const at = join(path, entry.name);
      if (entry.isDirectory()) {
        walk(at, false);
        continue;
      }
      files += 1;
      bytes += lstatSync(at, { throwIfNoEntry: false })?.size ?? 0;
      if (isRuns && entry.name.endsWith(".json") && RUN_ID_PATTERN.test(entry.name.slice(0, -5))) runs += 1;
    }
  };
  const root = join(location.projectRoot, LOCAL_DIR);
  const entries = list(root).filter((e) => e.name !== lock);
  for (const entry of entries) {
    if (entry.isDirectory()) walk(join(root, entry.name), entry.name === "runs");
    else {
      files += 1;
      bytes += lstatSync(join(root, entry.name), { throwIfNoEntry: false })?.size ?? 0;
    }
  }
  return { files, bytes, runs, entries: entries.map((e) => e.name).sort() };
}

/**
 * Deletes everything in `.speckeeper/local/` and returns what it was (PRV-04).
 * Specs and evidence are elsewhere and stay. Throws `LockHeldError` while
 * another command is at work. Leaves no run record: it would be the only one.
 */
export async function purgeLocal(location: SpecLocation): Promise<LocalContents> {
  if (localContents(location).entries.length === 0) return { files: 0, bytes: 0, runs: 0, entries: [] };
  return withProjectLock(location, "purge", async () => {
    const contents = localContents(location);
    // A symbolic link in there is removed, not followed.
    for (const name of contents.entries) rmSync(join(location.projectRoot, LOCAL_DIR, name), { recursive: true, force: true });
    return contents;
  });
}
