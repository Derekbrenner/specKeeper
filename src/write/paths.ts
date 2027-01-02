import { lstatSync, realpathSync } from "node:fs";
import type { Stats } from "node:fs";
import { join, sep } from "node:path";
import type { SpecLocation } from "../documents/index.ts";
import { STATE_DIR, relativePathProblem } from "../project/index.ts";

/** The target is not one the tool may write to (APP-08). */
export class PathRejectedError extends Error {
  readonly path: string;

  constructor(path: string, why: string) {
    super(`refusing to write ${JSON.stringify(path)}: ${why}`);
    this.path = path;
  }
}

/** `spec` is a Markdown file under the spec root, `state` anything under `.speckeeper/`. */
export type WriteArea = "spec" | "state";

function lstat(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw e;
  }
}

/**
 * Checks a write target and returns its absolute path. The path must be
 * plain and relative, lie inside its area, and pass through no symbolic
 * link below the area's root. The spec root itself may be a link, as long as
 * it stays inside the project. Called again right before every rename.
 */
export function checkWritePath(location: SpecLocation, path: string, area: WriteArea): string {
  const reject = (why: string): never => {
    throw new PathRejectedError(path, why);
  };
  const problem = relativePathProblem(path);
  if (problem) reject(`the path ${problem}`);
  const root = area === "spec" ? location.specRoot : STATE_DIR;
  if (!path.startsWith(`${root}/`)) reject(`it is not under ${root}/`);
  const below = path.slice(root.length + 1).split("/");
  if (area === "spec") {
    if (!path.toLowerCase().endsWith(".md")) reject("a specification file ends in .md");
    if (below.some((s) => s.startsWith("."))) reject("dot files and dot directories are not read as specifications");
  }

  const projectReal = realpathSync(location.projectRoot);
  const inside = projectReal.endsWith(sep) ? projectReal : projectReal + sep;
  let at = location.projectRoot;
  for (const segment of root.split("/")) {
    at = join(at, segment);
    const stat = lstat(at);
    if (!stat) break;
    if (stat.isSymbolicLink() && area === "state") reject(`${root} is a symbolic link`);
    let real = "";
    try {
      real = realpathSync(at);
    } catch {
      reject(`${root} is a broken symbolic link`);
    }
    if (!real.startsWith(inside)) reject(`${root} is a symbolic link that leaves the project`);
  }
  at = join(location.projectRoot, root);
  for (const [i, segment] of below.entries()) {
    at = join(at, segment);
    const stat = lstat(at);
    if (!stat) break;
    if (stat.isSymbolicLink()) reject("it passes through a symbolic link");
    if (i < below.length - 1 ? !stat.isDirectory() : !stat.isFile()) reject("it is not a regular file in a directory");
  }
  return join(location.projectRoot, path);
}
