/**
 * The plan of `speckeeper document` (NEW-02): which documents the surveyed
 * files belong to, and what of each is sent. Pure and deterministic: the same
 * files and specs give the same plan, and no model has a say in it.
 */
import type { SpecSet } from "../documents/index.ts";
import { matchesAnyGlob } from "../project/index.ts";

/** One document a run will ask the model about. */
export interface PlannedDocument {
  /**
   * What names it before the model answers: the spec file of an existing
   * document, or the first glob of a new one.
   */
  readonly key: string;
  /** The document that already covers these files; null when one is to be created. */
  readonly existing: { readonly id: string; readonly path: string; readonly title: string } | null;
  /** The globs the document covers. For a new document these are written to it as they are. */
  readonly paths: readonly string[];
  /** The surveyed files it covers, sorted. */
  readonly files: readonly string[];
  /** Why nothing can be written to an existing document, so nothing is sent for it; null when it can. */
  readonly blocked: string | null;
}

const directory = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * Assigns every file to one document.
 *
 * 1. A file an existing document covers with its `paths` belongs to that
 *    document, the first in path order when several do. So a rerun asks about
 *    the same document again, whatever its ID, path and title are.
 * 2. The other files are grouped by the directory they are in, one new
 *    document per directory. Its glob is `dir/**` when no surveyed file lies
 *    in a directory below, else `dir/*`, so that sibling documents never
 *    overlap. Files at the project root get `*`.
 * 3. When every file of a group was named on the command line itself, the
 *    group covers those files and not the whole directory.
 */
export function planDocuments(set: SpecSet, files: readonly string[], roots: readonly string[]): PlannedDocument[] {
  const covering = set.documents.filter((d) => d.id !== null && d.meta !== null && (d.meta.paths ?? []).length > 0 && set.byId.get(d.id)!.length === 1);
  const existing = new Map<string, string[]>();
  const fresh = new Map<string, string[]>();
  for (const file of files) {
    const owner = covering.find((d) => matchesAnyGlob(d.meta!.paths!, file));
    const [groups, key] = owner ? [existing, owner.path] : [fresh, directory(file)];
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }
  const directories = new Set(files.map(directory));
  const hasBelow = (dir: string): boolean => [...directories].some((d) => d !== dir && (dir === "" || d.startsWith(`${dir}/`)));

  const planned: PlannedDocument[] = [];
  for (const [path, covered] of existing) {
    const document = covering.find((d) => d.path === path)!;
    const blocked = set.readOnlyPaths.has(path) || !document.writable ? "the document has errors and cannot be written to; run `speckeeper check`" : null;
    planned.push({ key: path, existing: { id: document.id!, path, title: document.meta!.title }, paths: document.meta!.paths!, files: covered, blocked });
  }
  for (const [dir, covered] of fresh) {
    const named = covered.every((f) => roots.includes(f));
    const glob = dir === "" ? "*" : `${dir}/${hasBelow(dir) ? "*" : "**"}`;
    const paths = named ? covered : [glob];
    planned.push({ key: paths[0]!, existing: null, paths, files: covered, blocked: null });
  }
  return planned.sort((a, b) => (a.files[0]! < b.files[0]! ? -1 : 1));
}

/** What a file is to a reader who wants behavior: tests say it, interfaces name it, the rest implements it. */
export type FileClass = "test" | "interface" | "implementation";

const TEST = /(?:^|\/)(?:__tests__|tests?|spec)\/|(?:^|\/)test_[^/]*$|[._-](?:test|spec)\.[^./]+$|_test\.[^./]+$/i;
const DECLARATIONS = /\.d\.[cm]?ts$|\.(?:h|hpp|hh|pyi|proto|graphql)$|(?:^|\/)(?:index|mod|lib|main|__init__)\.[^./]+$/i;
/** How common languages mark a declaration others can use, at the start of a line. */
const PUBLIC = /^[ \t]*(?:export\b|pub[ \t(]|public\b|module\.exports\b|exports\.\w|func[ \t]+(?:\([^)\n]*\)[ \t]*)?[A-Z])/m;

export function classifyFile(path: string, text: string): FileClass {
  if (TEST.test(path)) return "test";
  return DECLARATIONS.test(path) || PUBLIC.test(text) ? "interface" : "implementation";
}

/**
 * What one request may hold of the project, in UTF-8 bytes: about 60,000
 * tokens at the estimate's 2.25 bytes a token. A starting point, to tune on
 * the first real repository (README, open decisions).
 */
export const DEFAULT_BUDGET_BYTES = 135_000;

const ORDER: Readonly<Record<FileClass, number>> = { test: 0, interface: 1, implementation: 2 };

/**
 * Chooses what to send of a document's files: tests first, then files with
 * exported interfaces, then other implementation, each in path order, whole
 * files only, for as long as they fit the budget. A file that does not fit is
 * left out and smaller ones after it are still tried. What is left out is for
 * the caller to report as not analyzed.
 */
export function selectFiles<F extends { readonly path: string; readonly text: string; readonly bytes: number }>(
  files: readonly F[],
  budgetBytes: number = DEFAULT_BUDGET_BYTES,
): { readonly sent: F[]; readonly leftOut: F[] } {
  const ranked = files
    .map((file) => ({ file, rank: ORDER[classifyFile(file.path, file.text)] }))
    .sort((a, b) => a.rank - b.rank || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
  const sent: F[] = [];
  const leftOut: F[] = [];
  let used = 0;
  for (const { file } of ranked) {
    if (used + file.bytes <= budgetBytes) {
      sent.push(file);
      used += file.bytes;
    } else leftOut.push(file);
  }
  return { sent, leftOut };
}
