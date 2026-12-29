import { randomBytes } from "node:crypto";
import { closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SpecLocation } from "../documents/index.ts";
import { checkWritePath } from "./paths.ts";
import type { WriteArea } from "./paths.ts";

/** Moments a caller can observe while files are written. Tests use them to interfere. */
export type WriteStep = "before-rename" | "after-rename";
export type WriteObserver = (step: WriteStep, path: string) => void;

/** The file's bytes; null when it does not exist. */
export function readIfExists(absolute: string): Uint8Array | null {
  try {
    return readFileSync(absolute);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

export function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return a === null || b === null ? a === b : Buffer.compare(a, b) === 0;
}

/** Writes a new sibling temporary file, flushed to disk, and returns its path. */
export function writeSibling(absolute: string, bytes: Uint8Array | string, mode: number | null): string {
  const temporary = join(dirname(absolute), `.${basename(absolute)}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  const fd = openSync(temporary, "wx");
  try {
    writeFileSync(fd, bytes);
    if (mode !== null) fchmodSync(fd, mode & 0o777);
    fsyncSync(fd);
  } catch (e) {
    rmSync(temporary, { force: true });
    throw e;
  } finally {
    closeSync(fd);
  }
  return temporary;
}

/**
 * Replaces a file's contents if it still holds `base` (APP-03). `next` null
 * deletes it, `base` null means it must not exist. The target is read again
 * immediately before the rename; when it differs nothing is written and
 * the result is `changed`.
 */
export function replaceFile(
  location: SpecLocation,
  path: string,
  area: WriteArea,
  base: Uint8Array | null,
  next: Uint8Array | null,
  observe: WriteObserver = () => {},
): "written" | "changed" {
  const absolute = checkWritePath(location, path, area);
  const result = swapFile(absolute, base, next, () => {
    observe("before-rename", path);
    checkWritePath(location, path, area);
  });
  if (result === "written") observe("after-rename", path);
  return result;
}

/** The rename itself, for a path the caller has checked. `recheck` runs before the target is read again. */
export function swapFile(absolute: string, base: Uint8Array | null, next: Uint8Array | null, recheck: () => void): "written" | "changed" {
  let temporary: string | null = null;
  try {
    if (next !== null) {
      mkdirSync(dirname(absolute), { recursive: true });
      const mode = base === null ? null : (statSync(absolute, { throwIfNoEntry: false })?.mode ?? null);
      temporary = writeSibling(absolute, next, mode);
    }
    recheck();
    if (!sameBytes(readIfExists(absolute), base)) return "changed";
    if (temporary === null) rmSync(absolute, { force: true });
    else renameSync(temporary, absolute);
    temporary = null;
    return "written";
  } finally {
    if (temporary !== null) rmSync(temporary, { force: true });
  }
}
