import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Diagnostic, DiagnosticCode, Severity } from "./diagnostics.ts";
import { parseDocument } from "./document.ts";
import type { SpecDocument } from "./document.ts";
import { buildSpecSet } from "./set.ts";
import type { SpecSet } from "./set.ts";

export interface SpecLocation {
  /** Absolute path of the project root. */
  readonly projectRoot: string;
  /** Spec root relative to the project root, with forward slashes, e.g. `specs`. */
  readonly specRoot: string;
}

/**
 * Reads every `.md` file under the spec root, in path order, and validates
 * them together. Only reads: no Git, network, model or database, and no writes.
 * Dot directories are skipped and symbolic links are not followed.
 */
export async function loadSpecSet(location: SpecLocation): Promise<SpecSet> {
  const { projectRoot, specRoot } = location;
  const extra: Diagnostic[] = [];
  const note = (severity: Severity, code: DiagnosticCode, path: string, message: string): void => {
    extra.push({ severity, code, message, path, line: 1, column: 1, span: null, blocksWrites: severity === "error" });
  };
  const documents: SpecDocument[] = [];

  const walk = async (relative: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(join(projectRoot, relative), { withFileTypes: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (relative === specRoot && (code === "ENOENT" || code === "ENOTDIR")) {
        note("note", "missing-spec-root", relative, `spec root ${relative}/ does not exist; nothing to check`);
      } else {
        note("error", "unreadable-file", relative, `cannot read directory: ${code ?? String(e)}`);
      }
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = `${relative}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        if (entry.name.toLowerCase().endsWith(".md")) {
          note("note", "skipped-symlink", path, "symbolic link is not followed");
        }
      } else if (entry.isDirectory()) {
        if (!entry.name.startsWith(".")) await walk(path);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        try {
          documents.push(parseDocument(await readFile(join(projectRoot, path)), path));
        } catch (e) {
          note("error", "unreadable-file", path, `cannot read file: ${(e as NodeJS.ErrnoException).code ?? String(e)}`);
        }
      }
    }
  };
  await walk(specRoot.replace(/\/+$/, ""));
  return buildSpecSet(documents, extra);
}
