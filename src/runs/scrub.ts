import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, win32 } from "node:path";

const OUTSIDE = "<outside the project>";
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Turns text a run wants recorded into text without absolute local paths or, by `redact`, secrets (PRV-01, PRV-04). */
export interface Scrubber {
  readonly text: (value: string) => string;
  /** A path or a command-line argument: one that points outside the project keeps only its last part. */
  readonly path: (value: string) => string;
  /** A message from the system, which may quote any path. */
  readonly message: (value: string) => string;
  /** `text` for every string in a value; `path` for those under a key named `path`. */
  readonly deep: <T>(value: T) => T;
}

export function scrubber(projectRoot: string, redact: (text: string) => string = (t) => t): Scrubber {
  let real = projectRoot;
  try {
    real = realpathSync(projectRoot);
  } catch {
    // Use the name as given.
  }
  const roots = [...new Set([real, projectRoot])].filter((r) => r.length > 1).sort((a, b) => b.length - a.length);
  const home = homedir();
  const rules: [RegExp, string][] = [
    ...roots.flatMap((r): [RegExp, string][] => [
      [new RegExp(`${escape(r)}[\\\\/]`, "g"), ""],
      [new RegExp(`${escape(r)}(?![\\w.-])`, "g"), "."],
    ]),
    ...(home.length > 1 ? [[new RegExp(`${escape(home)}(?![\\w.-])`, "g"), "~"] as [RegExp, string]] : []),
  ];
  const text = (value: string): string => rules.reduce((t, [pattern, by]) => t.replace(pattern, by), redact(value));
  const outside = (value: string): string => {
    const name = value.split(/[\\/]/).filter((s) => s !== "").at(-1);
    return name === undefined ? OUTSIDE : `${OUTSIDE}/${name}`;
  };
  // A sentence that starts with a slash, such as a reason about "/health", is not a path.
  const isOutside = (value: string): boolean =>
    /^~[\\/]/.test(value) || ((isAbsolute(value) || win32.isAbsolute(value)) && (!/\s/.test(value) || existsSync(value)));
  const path = (value: string): string => {
    const clean = text(value);
    const flag = /^(--[\w-]+=)(.*)$/s.exec(clean);
    const [prefix, rest] = flag ? [flag[1]!, flag[2]!] : ["", clean];
    return prefix + (isOutside(rest) ? outside(rest) : rest);
  };
  const message = (value: string): string =>
    text(value).replace(/(['"])([^'"\r\n]+)\1/g, (all, quote: string, inner: string) => (isOutside(inner) ? quote + outside(inner) + quote : all));
  const deep = <T>(value: T, key?: string): T => {
    if (typeof value === "string") return (key === "path" ? path(value) : text(value)) as T;
    if (Array.isArray(value)) return value.map((v) => deep(v)) as T;
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v, k)])) as T;
    return value;
  };
  return { text, path, message, deep: (value) => deep(value) };
}
