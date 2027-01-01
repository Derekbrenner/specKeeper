import { resolve } from "node:path";
import { projectOverviews, knownProjects } from "../projects/index.ts";
import type { ProjectOverview } from "../projects/index.ts";
import { CannotTrackError, cleanPath, trackFolder } from "../projects/track.ts";
import { EXIT_FAILED, EXIT_OK, UsageError } from "./io.ts";
import type { CliIo, Command } from "./io.ts";
import { plural, printable } from "./text.ts";
import { parseFlags } from "./write.ts";

function line(p: ProjectOverview): string {
  const head = `${p.name}${p.isDefault ? " (this folder)" : ""}\n  ${p.id === null ? "not tracked" : `id ${p.id}`}, ${p.path}\n`;
  const t = p.totals;
  const totals = t === null ? "" : `  ${plural(t.rules, "rule")} in ${plural(t.documents, "document")}${t.rules === 0 ? "" : `: ${[...Object.entries(t.byLabel), ...Object.entries(t.byStatus)].map(([tag, n]) => `${n} ${tag}`).join(", ")}`}; ${plural(t.openDisputes, "open dispute")}\n`;
  return head + totals + (p.problem === null ? "" : `  ${p.state}: ${p.problem}\n`);
}

/** `speckeeper projects add`: sets a folder up and tracks it, as adding it in the workspace does (UI-20). Claude Code is left alone: that is `init`. */
async function add(folder: string, io: CliIo, json: boolean): Promise<number> {
  let result;
  try {
    result = await trackFolder(resolve(io.cwd, cleanPath(folder)));
  } catch (e) {
    throw e instanceof CannotTrackError ? new UsageError(e.message) : e;
  }
  const { entry, added, created, filesWritten, warnings } = result;
  if (json) {
    io.stdout(JSON.stringify({ command: "projects add", ok: true, project: { id: entry.id, name: entry.name, path: entry.path }, added, created, filesWritten, warnings }, null, 2) + "\n");
    return EXIT_OK;
  }
  for (const warning of warnings) io.stderr(printable(`speckeeper: ${warning}\n`));
  const lines = [`${added ? "Added" : "Already on the list:"} ${entry.name} (id ${entry.id}), ${entry.path}`, ...(filesWritten.length > 0 ? ["Files written:", ...filesWritten.map((f) => `  ${f}`)] : []), "See it in the workspace: speckeeper serve"];
  io.stdout(printable(`${lines.join("\n")}\n`));
  return EXIT_OK;
}

/** `speckeeper projects`: the projects tracked in the workspace, and this folder's. Without `add` it reads only. */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({ args: [...args], options: { json: { type: "boolean", default: false } }, allowPositionals: true, strict: true });
  if (positionals.length > 0) {
    const [action, folder = ".", ...more] = positionals;
    if (action !== "add" || more.length > 0) throw new UsageError(action === "add" ? "name one folder to add" : `unknown action "${action}"; projects takes add, or nothing to list them`);
    return add(folder, io, values.json);
  }
  const known = knownProjects({ cwd: io.cwd });
  const projects = await projectOverviews(known.projects);
  if (values.json) {
    io.stdout(JSON.stringify({ command: "projects", ok: known.problem === null, projects, citationsChecked: false, problem: known.problem }, null, 2) + "\n");
  } else {
    io.stdout(printable(projects.length === 0 ? "No projects are tracked. Add one with `speckeeper projects add <folder>`, or in the workspace: speckeeper serve\n" : `${projects.map(line).join("\n")}\nStatuses are as recorded; citations were not checked against the code.\n`));
    if (known.problem !== null) io.stderr(`speckeeper: ${known.problem}\n`);
  }
  return known.problem === null ? EXIT_OK : EXIT_FAILED;
}

export const projectsCommand: Command = {
  name: "projects",
  usage: "speckeeper projects [add [folder]] [--json]",
  summary: "list the tracked projects, with their rules by label and status and their open disputes; add sets up a folder, this one by default, and adds it to the list",
  run,
};
