import { formatTags, isDocumentId } from "../documents/index.ts";
import { addRequirement } from "../requirements/index.ts";
import type { AddRequirementReport } from "../requirements/index.ts";
import { formatWriteSummary } from "../write/index.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { resolveProject } from "./project.ts";
import { printable } from "./text.ts";
import { tagPair, tagSet } from "./tag.ts";
import { WRITE_FLAGS, parseFlags, writeOptions } from "./write.ts";

export function formatAddReport(report: AddRequirementReport): string {
  const lines: string[] = [];
  if (report.message !== null) lines.push(`Not added: ${report.message}`);
  else if (report.write.outcome === "dry-run") lines.push(`Would add ${report.address} as a confirmed rule${report.documentCreated ? `, creating ${report.path}` : ""}.`);
  else lines.push(`Added ${report.address} as a confirmed rule, not implemented yet.`, `When the code is written: speckeeper implement ${report.address} --code <path>:<from>-<to> --quote <text>`);
  if (report.message === null && Object.keys(report.tags).length > 0) lines.push(`Tags: ${formatTags(report.tags)}`);
  lines.push(...report.notes.map((n) => `Note: ${n}`));
  return printable(lines.map((l) => `${l}\n`).join("") + formatWriteSummary(report.write));
}

async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({
    args: [...args],
    options: {
      ...WRITE_FLAGS,
      text: { type: "string" },
      example: { type: "string", multiple: true, default: [] },
      prefix: { type: "string" },
      id: { type: "string" },
      title: { type: "string" },
      paths: { type: "string", multiple: true, default: [] },
      note: { type: "string" },
      tag: { type: "string", multiple: true, default: [] },
      subsection: { type: "string" },
      description: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const [document, ...rest] = positionals;
  if (document === undefined || rest.length > 0) throw new UsageError("name the document to add to, such as combat.weapons");
  if (!isDocumentId(document)) throw new UsageError(`"${document}" is not a document ID: use lower case letters, digits, ".", "-" and "_", starting with a letter`);
  if (values.text === undefined) throw new UsageError("give the requirement with --text");
  if (values.example.length === 0) throw new UsageError("give at least one --example");
  if (values.id !== undefined && values.prefix !== undefined) throw new UsageError("give --id or --prefix, not both");
  if (values.description !== undefined && values.subsection === undefined) throw new UsageError("--description describes a sub-section that is created; name it with --subsection");
  // A person's own addition goes into a file with uncommitted changes too, as `confirm` does.
  const { allowDirty: _, ...options } = writeOptions(io, values);
  const report = await addRequirement(
    await resolveProject(io.cwd),
    {
      document,
      text: values.text,
      examples: values.example,
      ...(values.id === undefined ? {} : { id: values.id }),
      ...(values.prefix === undefined ? {} : { prefix: values.prefix }),
      ...(values.subsection === undefined ? {} : { subsection: values.subsection }),
      ...(values.description === undefined ? {} : { description: values.description }),
      ...(values.title === undefined ? {} : { title: values.title }),
      ...(values.paths.length === 0 ? {} : { paths: values.paths }),
      ...(values.note === undefined ? {} : { note: values.note }),
      ...(values.tag.length === 0 ? {} : { tags: tagSet(values.tag.map((t) => tagPair(t, "--tag"))) }),
    },
    options,
  );
  io.stdout(values.json ? JSON.stringify(report, null, 2) + "\n" : formatAddReport(report));
  return report.ok ? EXIT_OK : EXIT_FAILED;
}

export const addCommand: Command = {
  name: "add",
  usage: "speckeeper add <document> --text <requirement> --example <text>... [--prefix <TAG> | --id <ID>] [--subsection <heading> [--description <text>]] [--title <text>] [--paths <glob>]... [--tag <key>=<value>]... [--note <text>] [--dry-run] [--yes] [--json]",
  summary: "add a requirement as a confirmed rule, creating the document when there is none",
  run,
};
