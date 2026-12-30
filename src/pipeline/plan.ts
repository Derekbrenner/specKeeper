/**
 * The plan of `speckeeper document` (NEW-02): which documents the surveyed
 * files belong to, and what of each is sent. Pure and deterministic: the same
 * files, specs and feature map give the same plan.
 */
import { posix } from "node:path";
import { z } from "zod";
import type { SpecSet } from "../documents/index.ts";
import { describeIssues } from "../edits/index.ts";
import type { OutboundItem } from "../model/index.ts";
import { matchesAnyGlob, relativePathProblem } from "../project/index.ts";
import { REDACTED } from "../redact/index.ts";

/**
 * One feature of a map (NEW-11, NEW-12), as plain data: what the pick
 * proposes and a person may change before it goes to `documentCode`.
 */
export interface MappedFeature {
  /** What a user would call it. The title of its document. */
  readonly name: string;
  /** One line that tells it apart from the others. May be empty. */
  readonly scope: string;
  /** Globs or files that make it up, relative to the project root, tests included. */
  readonly paths: readonly string[];
}

const singleLine = z.string().trim().regex(/^[^\r\n\u2028\u2029]*$/, { error: "must be a single line" });
const FeatureMapSchema = z
  .array(
    z.object({
      name: singleLine.min(1).max(200),
      scope: singleLine.max(1000),
      paths: z.array(z.string().refine((s) => relativePathProblem(s) === null, { error: "must be a glob relative to the project root" })).min(1).max(5000),
    }),
  )
  .min(1)
  .max(500);

/**
 * A map as it may be used, from data of any origin. Throws an `Error` that
 * says what is wrong with it. It only groups what the survey found, so nothing
 * in it can make an excluded or ignored file readable (PRV-01).
 */
export function checkFeatureMap(value: unknown): MappedFeature[] {
  const parsed = FeatureMapSchema.safeParse(value);
  if (!parsed.success) throw new Error(`the feature map is not valid: ${describeIssues(parsed.error)}`);
  const seen = new Set<string>();
  for (const { name } of parsed.data) {
    const plain = name.toLowerCase();
    if (seen.has(plain)) throw new Error(`the feature map is not valid: two features are named ${JSON.stringify(name)}`);
    seen.add(plain);
  }
  return parsed.data;
}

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
  /** Those of `paths` an existing document does not have yet and gets, because the rest of its feature joins it (NEW-12). */
  readonly addedPaths: readonly string[];
  /** The mapped feature it is about; null without a map. */
  readonly feature: MappedFeature | null;
  /** The surveyed files it covers, sorted. */
  readonly files: readonly string[];
  /** Why nothing can be written to an existing document, so nothing is sent for it; null when it can. */
  readonly blocked: string | null;
}

/**
 * Code the project did not write, licenses, asset metadata and test fixtures,
 * where the path alone leaves no doubt (NEW-18): the part of the path that
 * says so, and what it is. Null for everything else, such as a folder
 * `src/vendor/`, which may be a feature; telling those apart is left to the
 * pick and to the request, which see more than one name.
 */
export function notOwnBehavior(path: string): { readonly part: string; readonly what: string } | null {
  const segments = path.split("/");
  const upTo = (i: number): string => segments.slice(0, i + 1).join("/");
  for (const [i, segment] of segments.slice(0, -1).entries()) {
    if (/^(?:node_modules|bower_components|third[_-]party)$/i.test(segment) || (i === 0 && segment === "vendor")) return { part: upTo(i), what: "code the project did not write" };
    if (/^(?:__fixtures__|__snapshots__|testdata)$/.test(segment) || (segment === "fixtures" && i > 0 && /^(?:tests?|spec|__tests__)$/.test(segments[i - 1]!))) return { part: upTo(i), what: "test fixtures" };
  }
  const name = segments.at(-1)!;
  if (/^(?:(?:UN)?LICEN[CS]E|COPYING|NOTICE|OFL)(?:[-_.][\w.-]*)?$/.test(name) || /^(?:(?:un)?licen[cs]e|copying|ofl)\.(?:txt|md)$/i.test(name)) return { part: path, what: "a license" };
  // Unity writes one beside every asset.
  if (/\.[^.]+\.meta$/i.test(name)) return { part: path, what: "asset metadata" };
  if (/\.snap$/i.test(name)) return { part: path, what: "test fixtures" };
  return null;
}

/** What a glob names before its first wildcard: `src/cart` for `src/cart/**`, and the empty string for `**`. */
function fixedPart(glob: string): string {
  const segments = glob.split("/");
  const wild = segments.findIndex((s) => /[*?[{]/.test(s));
  return (wild < 0 ? segments : segments.slice(0, wild)).join("/");
}

export interface SetAside {
  readonly path: string;
  readonly files: number;
  readonly reason: string;
}

/**
 * Takes out of the surveyed files what `notOwnBehavior` recognizes, unless it
 * is named: by a path or glob that leads to it or into it, not just to a
 * folder it is somewhere in.
 */
export function setAsideForeign(files: readonly string[], named: readonly string[]): { readonly files: string[]; readonly aside: SetAside[] } {
  const roots = named.map(fixedPart);
  const aside = new Map<string, SetAside>();
  const kept = files.filter((file) => {
    const found = notOwnBehavior(file);
    if (found === null || roots.some((r) => r === found.part || r.startsWith(`${found.part}/`))) return true;
    aside.set(found.part, { path: found.part, files: (aside.get(found.part)?.files ?? 0) + 1, reason: `left out as ${found.what}; name it to document it` });
    return false;
  });
  return { files: kept, aside: [...aside.values()] };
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
 *
 * With a feature map, 2 and 3 give way to it: the files of a feature no
 * document covers become one new document, or join the document that covers
 * the rest of the feature and nothing else. Files in no feature are in no
 * planned document; a file two features claim goes to the first.
 *
 * The implementation document holds values from code whose behavior is
 * described elsewhere, so it is the last to be taken for a file's document,
 * and with a map never is.
 */
export function planDocuments(set: SpecSet, files: readonly string[], roots: readonly string[], features?: readonly MappedFeature[]): PlannedDocument[] {
  const covering = set.documents.filter((d) => d.id !== null && d.meta !== null && (d.meta.paths ?? []).length > 0 && set.byId.get(d.id)!.length === 1);
  const ownerOf = (file: string): (typeof covering)[number] | undefined => {
    const owners = covering.filter((d) => matchesAnyGlob(d.meta!.paths!, file));
    return owners.find((d) => d.meta!.kind !== "implementation") ?? (features ? undefined : owners[0]);
  };
  const existingDocument = (path: string, covered: readonly string[]): PlannedDocument => {
    const document = covering.find((d) => d.path === path)!;
    const blocked = set.readOnlyPaths.has(path) || !document.writable ? "the document has errors and cannot be written to; run `speckeeper check`" : null;
    return { key: path, existing: { id: document.id!, path, title: document.meta!.title }, paths: document.meta!.paths!, addedPaths: [], feature: null, files: covered, blocked };
  };
  const inOrder = (planned: PlannedDocument[]): PlannedDocument[] => planned.sort((a, b) => (a.files[0]! < b.files[0]! ? -1 : 1));

  const existing = new Map<string, string[]>();
  if (features) {
    const featureOf = new Map(files.map((file) => [file, features.find((f) => matchesAnyGlob(f.paths, file))]));
    const fresh = new Map<MappedFeature, string[]>();
    for (const [file, feature] of featureOf) {
      if (!feature) continue;
      const owner = ownerOf(file);
      if (owner) existing.set(owner.path, [...(existing.get(owner.path) ?? []), file]);
      else fresh.set(feature, [...(fresh.get(feature) ?? []), file]);
    }
    const planned = new Map<string, PlannedDocument>();
    for (const [path, covered] of existing) {
      // The feature most of its code is in; the first of them when there are several.
      const of = features.map((f) => covered.filter((file) => featureOf.get(file) === f).length);
      planned.set(path, { ...existingDocument(path, covered), feature: features[of.indexOf(Math.max(...of))]! });
    }
    for (const [feature, covered] of fresh) {
      const globs = feature.paths.filter((g) => covered.some((file) => matchesAnyGlob([g], file)));
      const home = [...planned.values()]
        .filter((p) => p.feature === feature && p.blocked === null && covering.find((d) => d.path === p.key)!.meta!.kind === "behavior")
        .filter((p) => files.every((file) => !matchesAnyGlob(p.paths, file) || featureOf.get(file) === feature))
        .sort((a, b) => b.files.length - a.files.length)[0];
      if (home) planned.set(home.key, { ...home, paths: [...home.paths, ...globs], addedPaths: globs, files: [...home.files, ...covered].sort() });
      else planned.set(`new ${globs[0]!}`, { key: globs[0]!, existing: null, paths: globs, addedPaths: [], feature, files: covered, blocked: null });
    }
    return inOrder([...planned.values()]);
  }

  const fresh = new Map<string, string[]>();
  for (const file of files) {
    const owner = ownerOf(file);
    const [groups, key] = owner ? [existing, owner.path] : [fresh, directory(file)];
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }
  const directories = new Set(files.map(directory));
  const hasBelow = (dir: string): boolean => [...directories].some((d) => d !== dir && (dir === "" || d.startsWith(`${dir}/`)));

  const planned = [...existing].map(([path, covered]) => existingDocument(path, covered));
  for (const [dir, covered] of fresh) {
    const named = covered.every((f) => roots.includes(f));
    const glob = dir === "" ? "*" : `${dir}/${hasBelow(dir) ? "*" : "**"}`;
    const paths = named ? covered : [glob];
    planned.push({ key: paths[0]!, existing: null, paths, addedPaths: [], feature: null, files: covered, blocked: null });
  }
  return inOrder(planned);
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

const sizeOf = (files: readonly { readonly bytes: number }[]): number => files.reduce((n, f) => n + f.bytes, 0);

/** A file in parts of at most `capacity` bytes, cut between lines, each with its true line numbers. A longer line is a part of its own. */
function splitFile(file: OutboundItem, capacity: number): OutboundItem[] {
  const lines = file.text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
  const parts: OutboundItem[] = [];
  let from = 0;
  let bytes = 0;
  const cut = (to: number): void => {
    if (to === from) return;
    const text = lines.slice(from, to).join("");
    // How many secrets a part lost is counted from what replaced them; a file that lost none has none in any part.
    const redactions = file.redactions === 0 ? 0 : text.split(REDACTED).length - 1;
    parts.push({ ...file, lines: [from + 1, to], text, bytes, redactions });
    from = to;
    bytes = 0;
  };
  lines.forEach((line, i) => {
    const size = Buffer.byteLength(line);
    if (bytes + size > capacity) cut(i);
    bytes += size;
  });
  cut(lines.length);
  return parts;
}

/** Files in order, in groups of at most `capacity` bytes; a file that is larger is split. */
function chunk(files: readonly OutboundItem[], capacity: number): OutboundItem[][] {
  const chunks: OutboundItem[][] = [];
  let used = Infinity;
  for (const piece of files.flatMap((f) => (f.bytes <= capacity ? [f] : splitFile(f, capacity)))) {
    if (used + piece.bytes > capacity) {
      chunks.push([]);
      used = 0;
    }
    chunks.at(-1)!.push(piece);
    used += piece.bytes;
  }
  return chunks;
}

const withoutExtension = (path: string): string => path.replace(/(?<=[^/])\.[^./]+$/, "");
const stem = (path: string): string =>
  withoutExtension(path.slice(path.lastIndexOf("/") + 1))
    .replace(/^test_|[._-](?:test|spec)$/gi, "")
    .toLowerCase();

/** The file a test is about: the one with its name, the closest by folder when several have it, else the first it imports by a relative path. */
function testedBy(test: OutboundItem, code: readonly OutboundItem[]): OutboundItem | null {
  const folders = new Set(directory(test.path).split("/"));
  const near = (file: OutboundItem): number => directory(file.path).split("/").filter((s) => folders.has(s)).length;
  const named = code.filter((f) => stem(f.path) === stem(test.path)).sort((a, b) => near(b) - near(a))[0];
  if (named) return named;
  for (const [, target] of test.text.matchAll(/["'](\.{1,2}\/[^"'\n]+)["']/g)) {
    const path = posix.join(directory(test.path), target!);
    const imported = code.find((f) => f.path === path || withoutExtension(f.path) === withoutExtension(path) || withoutExtension(f.path) === path || withoutExtension(f.path) === `${path}/index`);
    if (imported) return imported;
  }
  return null;
}

/**
 * A document's files as the requests they are sent in (NEW-15). What fits one
 * request is one, tests first and then exported interfaces, as `selectFiles`
 * orders them. What does not is spread over several of at most `budgetBytes`,
 * and nothing is left out:
 *
 * - a test is in the request that has the code it tests;
 * - a file larger than a request is split between lines;
 * - when code and its tests do not fit together, the smaller side goes into
 *   every request that holds a part of the larger. When neither is small
 *   enough for that, part goes with part.
 *
 * Only a single line longer than the budget makes a request exceed it.
 */
export function batchFiles(files: readonly OutboundItem[], budgetBytes: number = DEFAULT_BUDGET_BYTES): OutboundItem[][] {
  const ranked = selectFiles(files, Infinity).sent;
  if (sizeOf(ranked) <= budgetBytes) return ranked.length === 0 ? [] : [ranked];
  const order = new Map(ranked.map((f, i) => [f.path, i]));
  const isTest = (f: OutboundItem): boolean => classifyFile(f.path, "") === "test";
  const code = ranked.filter((f) => !isTest(f));
  const units = new Map<string, { code: OutboundItem[]; tests: OutboundItem[] }>(code.map((f) => [f.path, { code: [f], tests: [] }]));
  for (const test of ranked.filter(isTest)) {
    const about = testedBy(test, code);
    if (about) units.get(about.path)!.tests.push(test);
    else units.set(test.path, { code: [], tests: [test] });
  }

  const batches: OutboundItem[][] = [];
  const place = (piece: readonly OutboundItem[]): void => {
    const room = batches.find((b) => sizeOf(b) + sizeOf(piece) <= budgetBytes);
    if (room) room.push(...piece.filter((f) => !room.some((x) => x.path === f.path && x.lines?.[0] === f.lines?.[0])));
    else batches.push([...piece]);
  };
  // In path order, so that what lies together is read together where there is room.
  for (const [, unit] of [...units].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [small, large] = sizeOf(unit.code) < sizeOf(unit.tests) ? [unit.code, unit.tests] : [unit.tests, unit.code];
    if (sizeOf(small) + sizeOf(large) <= budgetBytes) place([...small, ...large]);
    else if (sizeOf(small) <= budgetBytes / 2) for (const part of chunk(large, budgetBytes - sizeOf(small))) place([...small, ...part]);
    else {
      const [a, b] = [chunk(small, Math.floor(budgetBytes / 2)), chunk(large, Math.floor(budgetBytes / 2))];
      for (let i = 0; i < Math.max(a.length, b.length); i += 1) place([...(a[i] ?? []), ...(b[i] ?? [])]);
    }
  }
  return batches.map((b) => b.sort((x, y) => order.get(x.path)! - order.get(y.path)! || (x.lines?.[0] ?? 0) - (y.lines?.[0] ?? 0)));
}
