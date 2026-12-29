/**
 * The registry of tracked projects: which folders the workspace may open.
 * One JSON file per user, outside every repository, so that it is never
 * committed and holds what a repository must not: absolute local paths
 * (PRV-04).
 *
 *   macOS    ~/Library/Application Support/SpecKeeper/projects.json
 *   Windows  %APPDATA%\SpecKeeper\projects.json
 *   others   $XDG_CONFIG_HOME/speckeeper/projects.json, or ~/.config/speckeeper/
 *
 * `SPECKEEPER_HOME` names another directory for it. Tests always set it or
 * pass a directory; under `node --test` the default location is refused, so
 * no test can write to a person's real registry.
 *
 *   { "schema": 1, "projects": [ { "id", "path", "name", "addedAt", "lastOpenedAt" } ] }
 *
 * The file is read again whenever it changes, so two servers, or a server and
 * a hand edit, see each other's changes. A file that cannot be read as a
 * registry is set aside under another name, never deleted, and an empty
 * registry takes its place.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { z } from "zod";

export const REGISTRY_ENV = "SPECKEEPER_HOME";
export const REGISTRY_FILE = "projects.json";
export const REGISTRY_SCHEMA = 1;

export class RegistryError extends Error {}

/** The directory the registry is kept in. Throws when `SPECKEEPER_HOME` is not an absolute path. */
export function registryDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const override = env[REGISTRY_ENV];
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) throw new RegistryError(`${REGISTRY_ENV} must be an absolute path to a directory`);
    return override;
  }
  // `node --test` sets this in every test process.
  if (env["NODE_TEST_CONTEXT"] !== undefined) throw new RegistryError(`a test must set ${REGISTRY_ENV} or pass a registry directory: the real registry is never used under test`);
  const home = env["HOME"] || homedir();
  if (platform === "darwin") return join(home, "Library", "Application Support", "SpecKeeper");
  if (platform === "win32") return join(env["APPDATA"] || join(home, "AppData", "Roaming"), "SpecKeeper");
  return join(env["XDG_CONFIG_HOME"] && isAbsolute(env["XDG_CONFIG_HOME"]) ? env["XDG_CONFIG_HOME"] : join(home, ".config"), "speckeeper");
}

export const PROJECT_ID_PATTERN = /^[a-z0-9]{8,32}$/;

const EntrySchema = z.strictObject({
  /** Stable for as long as the project is tracked: links and bookmarks hold it. Random, so it says nothing about the folder. */
  id: z.string().regex(PROJECT_ID_PATTERN),
  /** The folder, absolute and with links resolved, as it was when added. */
  path: z.string().refine((p) => isAbsolute(p), "must be an absolute path"),
  /** Shown in the list. The folder's name unless changed in the file. */
  name: z.string().min(1).max(200),
  addedAt: z.iso.datetime(),
  lastOpenedAt: z.iso.datetime().nullable(),
});
export type RegistryEntry = z.infer<typeof EntrySchema>;

const FileSchema = z.strictObject({ schema: z.literal(REGISTRY_SCHEMA), projects: z.array(EntrySchema) });

export interface Registry {
  /** The file, for telling the person where it is. */
  readonly file: string;
  /** Tracked projects, in the order added. Throws `RegistryError` when the file is from a newer version or cannot be read at all. */
  readonly list: () => readonly RegistryEntry[];
  readonly get: (id: string) => RegistryEntry | null;
  /** The entry of a folder, by its resolved path. */
  readonly byPath: (path: string) => RegistryEntry | null;
  /** Tracks a folder. `path` is absolute with links resolved. Returns the entry it already has when it is tracked. */
  readonly add: (path: string, name?: string) => RegistryEntry;
  /** Stops tracking. Touches nothing in the folder. False when no such project was tracked. */
  readonly remove: (id: string) => boolean;
  /** Notes that the project was opened now. */
  readonly opened: (id: string) => void;
  /** Where a file that could not be read as a registry was moved to, since this registry was opened; null when none was. */
  readonly setAside: () => string | null;
}

export function openRegistry(dir: string, now: () => Date = () => new Date()): Registry {
  if (!isAbsolute(dir)) throw new RegistryError("the registry directory must be an absolute path");
  const file = join(dir, REGISTRY_FILE);
  let cached: { readonly stamp: string; readonly entries: readonly RegistryEntry[] } | null = null;
  let aside: string | null = null;

  const stamp = (): string | null => {
    try {
      const s = statSync(file);
      return `${s.size}:${s.mtimeMs}:${s.ino}`;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new RegistryError(`the list of projects at ${file} cannot be read: ${(e as Error).message}`);
    }
  };

  const save = (entries: readonly RegistryEntry[]): void => {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temporary = join(dir, `.${REGISTRY_FILE}.${process.pid}.${randomBytes(4).toString("hex")}`);
      writeFileSync(temporary, JSON.stringify({ schema: REGISTRY_SCHEMA, projects: entries }, null, 2) + "\n", { mode: 0o600 });
      renameSync(temporary, file);
    } catch (e) {
      throw new RegistryError(`the list of projects at ${file} cannot be written: ${(e as Error).message}`);
    }
    cached = null;
  };

  const load = (): readonly RegistryEntry[] => {
    const at = stamp();
    if (at === null) return [];
    if (cached?.stamp === at) return cached.entries;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (e) {
      throw new RegistryError(`the list of projects at ${file} cannot be read: ${(e as Error).message}`);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    const schema = (json as { schema?: unknown } | null | undefined)?.schema;
    if (typeof schema === "number" && schema > REGISTRY_SCHEMA) {
      throw new RegistryError(`the list of projects at ${file} was written by a newer SpecKeeper (schema ${schema}); update this one, and the file is left as it is`);
    }
    const parsed = FileSchema.safeParse(json);
    if (!parsed.success) {
      // Kept for the person to look at; an empty registry is the start of a new one.
      const moved = join(dir, `projects.unreadable-${now().toISOString().replace(/[:.]/g, "")}.json`);
      try {
        renameSync(file, moved);
      } catch (e) {
        throw new RegistryError(`the list of projects at ${file} is damaged and cannot be moved aside: ${(e as Error).message}`);
      }
      aside = moved;
      cached = null;
      return [];
    }
    // The first of two entries with one ID or one folder stands.
    const ids = new Set<string>();
    const paths = new Set<string>();
    const entries = parsed.data.projects.filter((p) => {
      if (ids.has(p.id) || paths.has(p.path)) return false;
      ids.add(p.id);
      paths.add(p.path);
      return true;
    });
    cached = { stamp: at, entries };
    return entries;
  };

  const newId = (taken: readonly RegistryEntry[]): string => {
    for (;;) {
      const id = randomBytes(6).toString("hex");
      if (!taken.some((p) => p.id === id)) return id;
    }
  };

  return {
    file,
    list: load,
    get: (id) => load().find((p) => p.id === id) ?? null,
    byPath: (path) => load().find((p) => p.path === path) ?? null,
    add: (path, name) => {
      if (!isAbsolute(path)) throw new RegistryError("a project is tracked by its absolute path");
      const entries = load();
      const existing = entries.find((p) => p.path === path);
      if (existing) return existing;
      const entry: RegistryEntry = { id: newId(entries), path, name: (name ?? basename(path)).slice(0, 200) || path.slice(0, 200), addedAt: now().toISOString(), lastOpenedAt: null };
      save([...entries, entry]);
      return entry;
    },
    remove: (id) => {
      const entries = load();
      if (!entries.some((p) => p.id === id)) return false;
      save(entries.filter((p) => p.id !== id));
      return true;
    },
    opened: (id) => {
      const entries = load();
      if (!entries.some((p) => p.id === id)) return;
      const time = now().toISOString();
      save(entries.map((p) => (p.id === id ? { ...p, lastOpenedAt: time } : p)));
    },
    setAside: () => aside,
  };
}
