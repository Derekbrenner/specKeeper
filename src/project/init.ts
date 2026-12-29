import { lstatSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { checkWritePath, readIfExists, replaceFile, swapFile, unifiedDiff, withProjectLock } from "../write/index.ts";
import { CONFIG_PATH, ConfigError, DEFAULT_EXCLUDE, DEFAULT_SPEC_ROOT, LOCAL_DIR, ProjectConfigSchema, parseProjectConfig, renderProjectConfig } from "./config.ts";
import type { ProjectConfig } from "./config.ts";
import { findConfiguredRoot } from "./project.ts";

export interface InitOptions {
  /** Project ID. Default: made from the folder's name. */
  readonly id?: string | undefined;
  readonly specRoot?: string | undefined;
  readonly dryRun?: boolean;
}

export interface InitResult {
  readonly projectRoot: string;
  readonly id: string;
  readonly specRoot: string;
  /** False when project.toml was there already. It is then left as it is. */
  readonly created: boolean;
  /** Relative to the project root. For a dry run, what would be written. */
  readonly filesWritten: readonly string[];
  readonly warnings: readonly string[];
  readonly diff: string;
}

/** A project ID from a folder name: `My Game!` gives `my-game`. */
export function projectIdFrom(name: string): string {
  const id = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/[-_.]+$/, "");
  return id === "" ? "project" : id;
}

const IGNORE_LINE = `${LOCAL_DIR}/`;

/**
 * Sets up a project in `cwd`: project.toml, and `.speckeeper/local/` in
 * .gitignore (NEW-01). Run again, or from below an existing project, it
 * keeps project.toml and only adds what is missing.
 */
export async function initProject(cwd: string, options: InitOptions = {}): Promise<InitResult> {
  const existingRoot = findConfiguredRoot(cwd);
  const projectRoot = existingRoot ?? resolve(cwd);

  let config: ProjectConfig;
  if (existingRoot !== null) {
    config = parseProjectConfig(new TextDecoder().decode(readIfExists(join(projectRoot, CONFIG_PATH))!));
    if ((options.id ?? config.id) !== config.id || (options.specRoot ?? config.spec_root).replace(/\/+$/, "") !== config.spec_root) {
      throw new ConfigError(`${CONFIG_PATH} already exists with id ${config.id} and spec_root ${config.spec_root}; edit it to change them`);
    }
  } else {
    const parsed = ProjectConfigSchema.safeParse({
      schema: 1,
      id: options.id ?? projectIdFrom(basename(projectRoot)),
      spec_root: options.specRoot ?? DEFAULT_SPEC_ROOT,
      exclude: [...DEFAULT_EXCLUDE],
    });
    if (!parsed.success) throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    config = parsed.data;
  }

  const warnings: string[] = [];
  const location = { projectRoot, specRoot: config.spec_root };
  const configFile = existingRoot === null ? Buffer.from(renderProjectConfig(config), "utf8") : null;
  if (configFile) checkWritePath(location, CONFIG_PATH, "state");

  const ignorePath = join(projectRoot, ".gitignore");
  const ignoreBase = readIfExists(ignorePath);
  const ignoreNext = withIgnoreLine(ignoreBase, warnings);
  if (ignoreNext && lstatSync(ignorePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`.gitignore is a symbolic link; add the line ${IGNORE_LINE} to it yourself`);
  }

  const files = [...(configFile ? [CONFIG_PATH] : []), ...(ignoreNext ? [".gitignore"] : [])];
  if (!options.dryRun && files.length > 0) {
    await withProjectLock(location, "init", async () => {
      // .gitignore first, so that the lock and later local files are never seen by Git.
      if (ignoreNext && swapFile(ignorePath, ignoreBase, ignoreNext, () => {}) === "changed") {
        throw new Error(".gitignore changed while it was being written; run init again");
      }
      if (configFile && replaceFile(location, CONFIG_PATH, "state", null, configFile) === "changed") {
        throw new Error(`${CONFIG_PATH} was created by someone else in the meantime; run init again`);
      }
    });
  }
  return {
    projectRoot,
    id: config.id,
    specRoot: config.spec_root,
    created: existingRoot === null,
    filesWritten: files,
    warnings,
    diff:
      (configFile ? unifiedDiff(CONFIG_PATH, null, configFile) : "") +
      (ignoreNext ? unifiedDiff(".gitignore", ignoreBase, ignoreNext) : ""),
  };
}

/** .gitignore with the line added in the file's own line ending; null when it is there already. */
function withIgnoreLine(base: Uint8Array | null, warnings: string[]): Uint8Array | null {
  if (base === null) return Buffer.from(`${IGNORE_LINE}\n`, "utf8");
  const text = new TextDecoder().decode(base);
  const patterns = text.split(/\r?\n/).map((l) => l.trim().replace(/^\//, "").replace(/\/?\*{0,2}$/, ""));
  if (patterns.includes(".speckeeper")) {
    warnings.push(".gitignore ignores all of .speckeeper/; project.toml and evidence/ are meant to be committed");
  }
  if (patterns.includes(LOCAL_DIR)) return null;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const separator = text === "" || text.endsWith("\n") ? "" : eol;
  return Buffer.concat([base, Buffer.from(`${separator}${IGNORE_LINE}${eol}`, "utf8")]);
}
