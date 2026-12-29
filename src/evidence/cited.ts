import { lstat, readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { UNKNOWN_REVISION, notIgnored, openRepository, readBlobs } from "../git/index.ts";
import { isExcluded } from "../project/index.ts";
import { sourceLines } from "./rejection.ts";

/** A source reference and the commit it was read from: a rule's `sources` entry with the rule's `commit`. */
export interface CitedReference {
  readonly commit: string;
  readonly path: string;
  readonly lines: readonly [number, number];
  readonly quote?: string | undefined;
}

export interface CitedLines {
  /** The lines joined by `\n`, without a final one. */
  readonly text: string;
  /** The commit they were read from; null for the working tree. */
  readonly commit: string | null;
}

/**
 * Reads the lines rules cite, from the commit cited. When the commit is
 * unknown or no longer in the repository, reads the working tree instead, and
 * only believes it when the recorded quote is still in those lines.
 *
 * Null for lines that cannot be shown: gone, changed, excluded by
 * project.toml, ignored by Git or outside the project through a link (PRV-01).
 */
export async function readCitedLines(
  project: { readonly projectRoot: string; readonly exclude?: readonly string[] },
  references: readonly CitedReference[],
): Promise<(CitedLines | null)[]> {
  const allowed = references.filter((r) => !isExcluded(project, r.path));
  if (allowed.length === 0) return references.map(() => null);
  const repository = await openRepository(project.projectRoot);

  const key = (r: { commit: string; path: string }): string => `${r.commit}:${r.path}`;
  const committed = new Map<string, string>();
  if (repository) {
    const wanted = new Map(allowed.filter((r) => r.commit !== UNKNOWN_REVISION).map((r) => [key(r), { commit: r.commit, path: r.path }]));
    const blobs = await readBlobs(repository, [...wanted.values()]);
    [...wanted.keys()].forEach((k, i) => {
      const blob = blobs[i];
      if (blob) committed.set(k, blob.toString("utf8"));
    });
  }

  const missing = [...new Set(allowed.filter((r) => !committed.has(key(r))).map((r) => r.path))];
  const readable = repository ? await notIgnored(repository, missing) : new Set(missing);
  const present = new Map<string, string>();
  for (const path of missing) {
    const content = readable.has(path) ? await readInside(project.projectRoot, path) : null;
    if (content !== null) present.set(path, content.toString("utf8"));
  }

  return references.map((r) => {
    if (isExcluded(project, r.path)) return null;
    const blob = committed.get(key(r));
    const content = blob ?? present.get(r.path);
    if (content === undefined) return null;
    const text = sourceLines(content, r.lines);
    if (text === null) return null;
    if (blob === undefined && r.quote !== undefined && !text.includes(r.quote.replace(/\r\n?/g, "\n"))) return null;
    return { text, commit: blob === undefined ? null : r.commit };
  });
}

/** A regular file reached without any symbolic link below the project root. */
export async function readInside(projectRoot: string, path: string): Promise<Buffer | null> {
  try {
    const at = join(projectRoot, path);
    const [root, real] = await Promise.all([realpath(projectRoot), realpath(at)]);
    // On a file system that ignores case the real path may differ in case only.
    if (relative(root, real).split(sep).join("/").toLowerCase() !== path.toLowerCase()) return null;
    return (await lstat(at)).isFile() ? await readFile(at) : null;
  } catch {
    return null;
  }
}
