import { resolve } from "node:path";
import { openRepository } from "../git/index.ts";
import type { RepositoryResult } from "../repository/index.ts";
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

function repositoryLines(made: RepositoryResult): string[] {
  return [
    ...(made.commit !== null ? [`Made it a Git repository, first commit ${made.commit.slice(0, 7)}.`] : made.initialized ? ["Made it a Git repository."] : []),
    ...(made.github?.pushed ? [`Pushed to ${made.github.url}, a private repository.`] : []),
    ...made.notes,
  ];
}

/** `speckeeper projects add`: sets a folder up and tracks it, as adding it in the workspace does (UI-20). Claude Code is left alone: that is `init`. */
async function add(folder: string, io: CliIo, json: boolean, repository: "none" | "git" | "github"): Promise<number> {
  let result;
  try {
    result = await trackFolder(resolve(io.cwd, cleanPath(folder)));
  } catch (e) {
    throw e instanceof CannotTrackError ? new UsageError(e.message) : e;
  }
  const { entry, added, created, filesWritten, warnings } = result;
  const wanted = repository !== "none" && (await openRepository(entry.path)) === null;
  const made = wanted && io.repositories ? await io.repositories.create(entry.path, { github: repository === "github" }) : null;
  const code = made !== null && made.problem !== null ? EXIT_FAILED : EXIT_OK;
  if (json) {
    io.stdout(JSON.stringify({ command: "projects add", ok: true, project: { id: entry.id, name: entry.name, path: entry.path }, added, created, filesWritten, warnings, repository: made }, null, 2) + "\n");
    return code;
  }
  if (made !== null && made.problem !== null) io.stderr(printable(`speckeeper: ${made.problem}\n`));
  for (const warning of warnings) io.stderr(printable(`speckeeper: ${warning}\n`));
  const lines = [`${added ? "Added" : "Already on the list:"} ${entry.name} (id ${entry.id}), ${entry.path}`, ...(filesWritten.length > 0 ? ["Files written:", ...filesWritten.map((f) => `  ${f}`)] : []), ...(made !== null ? repositoryLines(made) : repository !== "none" ? ["It is in a Git repository already, which was left as it is."] : []), "See it in the workspace: speckeeper serve"];
  io.stdout(printable(`${lines.join("\n")}\n`));
  return code;
}

/** `speckeeper projects`: the projects tracked in the workspace, and this folder's. Without `add` it reads only. */
async function run(args: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseFlags({ args: [...args], options: { json: { type: "boolean", default: false }, git: { type: "boolean", default: false }, github: { type: "boolean", default: false } }, allowPositionals: true, strict: true });
  if (positionals.length > 0) {
    const [action, folder = ".", ...more] = positionals;
    if (action !== "add" || more.length > 0) throw new UsageError(action === "add" ? "name one folder to add" : `unknown action "${action}"; projects takes add, or nothing to list them`);
    return add(folder, io, values.json, values.github ? "github" : values.git ? "git" : "none");
  }
  if (values.git || values.github) throw new UsageError("--git and --github go with projects add");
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
  usage: "speckeeper projects [add [folder] [--git | --github]] [--json]",
  summary: "list the tracked projects, with their rules by label and status and their open disputes; add sets up a folder, this one by default, and adds it to the list; for a folder without Git, --git makes it a repository with a first commit and --github also creates a private GitHub repository and pushes to it",
  run,
};
