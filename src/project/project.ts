import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { SpecLocation } from "../documents/index.ts";
import { CONFIG_PATH, DEFAULT_MODEL, DEFAULT_REVIEW_MODE, DEFAULT_SPEC_ROOT, DEFAULT_TIMEOUT_SECONDS, parseProjectConfig } from "./config.ts";
import type { ReviewMode } from "./config.ts";

/** The `[model]` table with defaults filled in. */
export interface ModelSettings {
  readonly name: string;
  readonly timeoutSeconds: number;
}

/** The `[redact]` table: names of environment variables that hold secrets, and patterns (PRV-01). */
export interface RedactSettings {
  readonly env: readonly string[];
  readonly patterns: readonly string[];
}

/** A `[tags.<name>]` table: a dimension the project declares. */
export interface TagDimension {
  readonly key: string;
  readonly description: string | null;
  /** The values there may be, in display order; null for any. */
  readonly values: readonly string[] | null;
}

/** A project as every command sees it. */
export interface Project extends SpecLocation {
  /** False when there is no project.toml and the defaults apply. */
  readonly configured: boolean;
  /** The project ID; null when not configured. */
  readonly id: string | null;
  /** Exclusion globs, relative to the project root. */
  /** See `isExcluded`. */
  readonly exclude: readonly string[];
  readonly reviewMode: ReviewMode;
  readonly model: ModelSettings;
  readonly redact: RedactSettings;
  /** Declared tag dimensions, in display order. Absent when there are none. */
  readonly tagDimensions?: readonly TagDimension[];
}

/**
 * The nearest directory at or above `cwd` that holds project.toml. The search
 * stops at the top of the Git repository `cwd` is in, so a repository inside
 * someone else's project is not taken for part of it.
 */
export function findConfiguredRoot(cwd: string): string | null {
  for (let dir = resolve(cwd); ; ) {
    if (existsSync(join(dir, CONFIG_PATH))) return dir;
    const parent = dirname(dir);
    if (parent === dir || existsSync(join(dir, ".git"))) return null;
    dir = parent;
  }
}

/**
 * The project `cwd` belongs to. Without project.toml the project is `cwd`
 * itself with `specs/` as its spec root, so reading commands work on a bare
 * folder. Throws `ConfigError` when project.toml is invalid.
 */
export async function loadProject(cwd: string): Promise<Project> {
  const root = findConfiguredRoot(cwd);
  if (root === null) {
    return {
      projectRoot: resolve(cwd),
      specRoot: DEFAULT_SPEC_ROOT,
      configured: false,
      id: null,
      exclude: [],
      reviewMode: DEFAULT_REVIEW_MODE,
      model: { name: DEFAULT_MODEL, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS },
      redact: { env: [], patterns: [] },
    };
  }
  const config = parseProjectConfig(await readFile(join(root, CONFIG_PATH), "utf8"));
  return {
    projectRoot: root,
    specRoot: config.spec_root,
    configured: true,
    id: config.id,
    exclude: config.exclude,
    reviewMode: config.review,
    model: { name: config.model?.name ?? DEFAULT_MODEL, timeoutSeconds: config.model?.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS },
    redact: config.redact ?? { env: [], patterns: [] },
    ...(config.tags && Object.keys(config.tags).length > 0
      ? { tagDimensions: Object.entries(config.tags).map(([key, t]) => ({ key, description: t.description ?? null, values: t.values ?? null })) }
      : {}),
  };
}
