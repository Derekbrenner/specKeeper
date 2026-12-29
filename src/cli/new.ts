import { DOCUMENT_KINDS, isDocumentId, loadSpecSet } from "../documents/index.ts";
import type { DocumentKind } from "../documents/index.ts";
import { applyAsRun } from "../runs/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import type { WriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export interface NewReport {
  readonly command: "new";
  readonly ok: boolean;
  readonly id: string;
  readonly path: string;
  /** Why nothing was created; null when it was, or for a dry run would be. */
  readonly message: string | null;
  readonly write: WriteSummary;
}

/** Where a document of this ID goes: `combat.weapons` is `specs/combat/weapons.md`. */
export function documentPath(specRoot: string, id: string): string {
  return `${specRoot}/${id.split(".").filter((s) => s !== "").join("/")}.md`;
}

/** `combat.beam-weapons` is "Beam weapons" until its author knows better. */
function titleFrom(id: string): string {
  const name = id.split(".").filter((s) => s !== "").at(-1)!;
  const words = name.replace(/[-_]+/g, " ").trim() || name;
  return words[0]!.toUpperCase() + words.slice(1);
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: {
      ...WRITE_FLAGS,
      title: { type: "string" },
      kind: { type: "string", default: "behavior" },
      paths: { type: "string", multiple: true, default: [] },
    },
    allowPositionals: true,
    strict: true,
  });
  const [id, ...rest] = positionals;
  if (id === undefined || rest.length > 0) throw new UsageError("name one document ID, such as combat.weapons");
  if (!isDocumentId(id)) throw new UsageError(`"${id}" is not a document ID: use lower case letters, digits, ".", "-" and "_", starting with a letter`);
  if (!(DOCUMENT_KINDS as readonly string[]).includes(values.kind)) throw new UsageError(`--kind must be one of ${DOCUMENT_KINDS.join(", ")}`);

  const project = await resolveProject(io.cwd);
  const holder = (await loadSpecSet(project)).byId.get(id)?.[0];
  if (holder) throw new Error(`the document ID ${id} is taken by ${holder.path}`);
  const path = documentPath(project.specRoot, id);
  const create = { id, kind: values.kind as DocumentKind, title: values.title ?? titleFrom(id), paths: values.paths };
  const write = await applyAsRun(project, { documents: [{ path, create }] }, { ...writeOptions(io, values), command: "new", args: args.filter((a) => a !== "--json"), actor: "person" });

  const message = write.filesSkipped.find((f) => f.path === path)?.message ?? (write.outcome === "declined" ? "the change was not confirmed" : null);
  const report: NewReport = { command: "new", ok: message === null, id, path, message, write };
  if (values.json) io.stdout(JSON.stringify(report, null, 2) + "\n");
  else {
    io.stdout(formatWriteSummary(write));
    if (write.outcome === "written") io.stdout(`Add rules under Requirements, tagged like [${titleFrom(id).split(" ")[0]!.toUpperCase()}], then run \`speckeeper check --fix\` to number them.\n`);
  }
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const newCommand: Command = {
  name: "new",
  usage: "speckeeper new <id> [--title <text>] [--kind <kind>] [--paths <glob>]... [--dry-run] [--yes] [--json]",
  summary: "scaffold a hand-written document",
  run,
};
