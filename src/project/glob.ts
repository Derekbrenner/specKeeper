/**
 * The one glob matcher: for a document's `paths` and for the project's
 * `exclude` (DOC-01, PRV-01). Pure. Globs and paths are relative to the
 * project root with forward slashes, and case counts.
 *
 * - `*` is any run of characters within one segment, dot files included.
 * - `?` is one character, `[a-z]` and `[!a-z]` one of a set.
 * - `**` as a whole segment is any number of segments, also none, except at
 *   the end: `src/**` is everything below src and not src itself.
 * - `{a,b}` is either.
 * - A glob with no wildcard, such as `src/combat`, is that path and
 *   everything below it.
 */
type Test = (char: string) => boolean;
/** One segment's tokens; null stands for `*`. The string `**` is the segment `**`. */
type Segment = readonly (Test | null)[] | "**";

const MAX_ALTERNATIVES = 256;

/** `a/{b,c}` as `a/b` and `a/c`. A glob with more alternatives than anyone writes is taken literally. */
function expandBraces(glob: string): string[] {
  const done: string[] = [];
  const pending = [glob];
  while (pending.length > 0) {
    const next = pending.pop()!;
    const parts = firstBraces(next);
    if (parts === null) done.push(next);
    else for (const option of parts.options) pending.push(parts.before + option + parts.after);
    if (done.length + pending.length > MAX_ALTERNATIVES) return [glob];
  }
  return done;
}

function firstBraces(glob: string): { before: string; options: string[]; after: string } | null {
  for (let open = glob.indexOf("{"); open >= 0; open = glob.indexOf("{", open + 1)) {
    const options: string[] = [];
    let depth = 0;
    let from = open + 1;
    for (let i = open; i < glob.length; i += 1) {
      if (glob[i] === "{") depth += 1;
      else if (glob[i] === "," && depth === 1) {
        options.push(glob.slice(from, i));
        from = i + 1;
      } else if (glob[i] === "}" && --depth === 0) {
        options.push(glob.slice(from, i));
        if (options.length > 1) return { before: glob.slice(0, open), options, after: glob.slice(i + 1) };
        break;
      }
    }
  }
  return null;
}

function compileSegment(segment: string): Segment {
  if (segment === "**") return "**";
  const chars = [...segment];
  const tokens: (Test | null)[] = [];
  for (let i = 0; i < chars.length; i += 1) {
    const c = chars[i]!;
    const close = c === "[" ? chars.indexOf("]", i + (chars[i + 1] === "!" || chars[i + 1] === "^" ? 3 : 2)) : -1;
    if (c === "*") {
      if (tokens.at(-1) !== null) tokens.push(null);
    } else if (c === "?") {
      tokens.push(() => true);
    } else if (close > 0) {
      tokens.push(charSet(chars.slice(i + 1, close)));
      i = close;
    } else {
      tokens.push((x) => x === c);
    }
  }
  return tokens;
}

function charSet(body: string[]): Test {
  const negated = body[0] === "!" || body[0] === "^";
  const set = negated ? body.slice(1) : body;
  const ranges: [number, number][] = [];
  for (let i = 0; i < set.length; i += 1) {
    const from = set[i]!.codePointAt(0)!;
    if (set[i + 1] === "-" && i + 2 < set.length) {
      ranges.push([from, set[i + 2]!.codePointAt(0)!]);
      i += 2;
    } else {
      ranges.push([from, from]);
    }
  }
  return (x) => ranges.some(([a, b]) => x.codePointAt(0)! >= a && x.codePointAt(0)! <= b) !== negated;
}

/** Whether tokens match a whole segment. Steps back to the last `*` only, so it never blows up. */
function matchesSegment(tokens: readonly (Test | null)[], segment: string): boolean {
  const chars = [...segment];
  let t = 0;
  let star = -1;
  let resume = 0;
  for (let c = 0; c < chars.length; ) {
    const token = tokens[t];
    if (token === null) {
      star = t;
      t += 1;
      resume = c;
    } else if (token?.(chars[c]!)) {
      t += 1;
      c += 1;
    } else if (star >= 0) {
      t = star + 1;
      resume += 1;
      c = resume;
    } else {
      return false;
    }
  }
  while (tokens[t] === null) t += 1;
  return t === tokens.length;
}

const split = (path: string): string[] => path.split("/").filter((s) => s !== "" && s !== ".");

const compiled = new Map<string, readonly (readonly Segment[])[]>();

function compile(glob: string): readonly (readonly Segment[])[] {
  let patterns = compiled.get(glob);
  if (!patterns) {
    patterns = expandBraces(glob).flatMap((g) => {
      const segments = split(g);
      if (segments.length === 0) return g === "" ? [] : [["**" as const]]; // "." is the whole project
      const own = segments.map(compileSegment);
      return /[*?[]/.test(g) ? [own] : [own, [...own, "**" as const]];
    });
    if (compiled.size > 1000) compiled.clear();
    compiled.set(glob, patterns);
  }
  return patterns;
}

/** Positions in the pattern that remain possible after the path's segments. `pattern.length` is a full match. */
function advance(pattern: readonly Segment[], path: readonly string[]): Set<number> {
  const last = pattern.length - 1;
  // `**` before other segments may stand for none.
  const settle = (states: Set<number>): Set<number> => {
    for (const s of states) if (pattern[s] === "**" && s < last) states.add(s + 1);
    return states;
  };
  let states = settle(new Set([0]));
  for (const segment of path) {
    const next = new Set<number>();
    for (const s of states) {
      const token = pattern[s];
      if (token === undefined) continue;
      if (token === "**") {
        next.add(s);
        if (s === last) next.add(s + 1);
      } else if (matchesSegment(token, segment)) {
        next.add(s + 1);
      }
    }
    states = settle(next);
  }
  return states;
}

/** Whether the glob names this file. */
export function matchesGlob(glob: string, path: string): boolean {
  const segments = split(path);
  return segments.length > 0 && compile(glob).some((p) => advance(p, segments).has(p.length));
}

export function matchesAnyGlob(globs: readonly string[], path: string): boolean {
  return globs.some((g) => matchesGlob(g, path));
}

/** Whether the glob can name some file below this directory: `src/combat/**` reaches into `src`, `src/combat` and `src/combat/x`. */
export function globReachesInto(glob: string, directory: string): boolean {
  const segments = split(directory);
  return compile(glob).some((p) => [...advance(p, segments)].some((s) => s < p.length));
}

/**
 * Whether the globs speak about a path someone asks about: a file they name,
 * or a directory (`tree`) they can name a file below. `src/*` is the files
 * directly in src, so it says nothing about the directory src/combat. A path
 * that does not exist (`missing`) may have been either, and is taken as both.
 */
export function globsCover(globs: readonly string[], asked: { readonly path: string; readonly tree: boolean; readonly missing?: boolean | undefined }): boolean {
  if (asked.tree && globs.some((g) => globReachesInto(g, asked.path))) return true;
  return (!asked.tree || asked.missing === true) && matchesAnyGlob(globs, asked.path);
}

/** Whether project.toml excludes a path from being read as source (PRV-01). .gitignore is a separate question, for Git. */
export function isExcluded(project: { readonly exclude?: readonly string[] }, path: string): boolean {
  return matchesAnyGlob(project.exclude ?? [], path);
}
