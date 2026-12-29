import { loadSpecSet, renderBook } from "../documents/index.ts";
import { EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { parseFlags } from "./write.ts";

/**
 * `speckeeper book`: the combined view of the project's specs (DOC-10), on
 * stdout. It writes no file: the tool writes only under the spec root and
 * `.speckeeper/` (APP-01), and the copy belongs outside both. Redirect it to
 * where it is to be kept, for example `speckeeper book > Project-spec.md`.
 * Reads the documents once and calls no model.
 */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values } = parseFlags({
    args: [...args],
    options: { json: { type: "boolean", default: false }, "link-base": { type: "string" } },
    allowPositionals: false,
    strict: true,
  });
  const linkBase = values["link-base"] ?? "";
  if (linkBase !== "" && (!linkBase.endsWith("/") || /[\s()<>]/.test(linkBase))) throw new UsageError("--link-base is the path from the copy's folder to the project root, ending in a slash, such as ../");
  const project = await resolveProject(io.cwd);
  const book = renderBook(await loadSpecSet(project), { project: project.id, linkBase });
  io.stdout(values.json ? JSON.stringify({ command: "book", ok: true, specRoot: project.specRoot, documents: book.documents, notIncluded: book.notIncluded, totals: book.totals, markdown: book.markdown }, null, 2) + "\n" : book.markdown);
  return EXIT_OK;
}

export const bookCommand: Command = {
  name: "book",
  usage: "speckeeper book [--link-base <path>/] [--json]",
  summary: "print every document as one read-only Markdown text: product intent first, then by path, with source links, qualified IDs and labels",
  run,
};
